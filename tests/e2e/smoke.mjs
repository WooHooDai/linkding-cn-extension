import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { chromium } from "playwright-core";

const dist = resolve("dist/chrome");
if (!existsSync(resolve(dist, "manifest.json"))) {
  throw new Error("dist/chrome 不存在，请先运行 npm run build");
}

function chromePath() {
  const candidates = [
    process.env.LDCN_CHROMIUM,
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
  ].filter(Boolean);
  const found = candidates.find((path) => existsSync(path));
  if (!found) {
    throw new Error("找不到 Chromium/Chrome，可用 LDCN_CHROMIUM 指定可执行文件");
  }
  return found;
}

const errors = [];
const profile = mkdtempSync(resolve(tmpdir(), "ldcn-e2e-"));
const context = await chromium.launchPersistentContext(profile, {
  executablePath: chromePath(),
  headless: true,
  args: [
    "--no-sandbox",
    "--disable-dev-shm-usage",
    `--disable-extensions-except=${dist}`,
    `--load-extension=${dist}`,
  ],
});

try {
  await new Promise((resolve) => setTimeout(resolve, 1200));
  const worker = context.serviceWorkers()[0];
  assert(worker, "service worker 未启动");
  const extensionId = new URL(worker.url()).host;
  assert.match(extensionId, /^[a-p]{32}$/);

  // 默认快捷键由 manifest 建议、浏览器实际绑定；三个命令都必须绑定成功
  const commandEntries = await worker.evaluate(() => chrome.commands.getAll());
  for (const name of ["_execute_action", "search-bookmarks", "silent-bookmark"]) {
    const entry = commandEntries.find((item) => item.name === name);
    assert(entry, `缺少命令：${name}`);
    assert(entry.shortcut, `命令没有绑定快捷键：${name}`);
  }
  const manifestCommands = await worker.evaluate(() => chrome.runtime.getManifest().commands);
  const expectedShortcuts = {
    _execute_action: { default: "Alt+Shift+L", mac: "Alt+Shift+L" },
    "search-bookmarks": { default: "Alt+Shift+F", mac: "Alt+Shift+F" },
    "silent-bookmark": { default: "Alt+Shift+S", mac: "Alt+Shift+S" },
  };
  for (const [name, keys] of Object.entries(expectedShortcuts)) {
    const suggested = manifestCommands[name].suggested_key;
    assert.equal(suggested.default, keys.default, `默认快捷键不匹配：${name}`);
    if (process.platform === "darwin") {
      assert.equal(suggested.mac, keys.mac, `macOS 快捷键不匹配：${name}`);
    }
  }
  const actionPopup = await worker.evaluate(() => chrome.action.getPopup({}));
  assert.match(actionPopup, /popup\/index\.html$/, "工具栏图标没有恢复弹窗");

  const popup = await context.newPage();
  popup.on("pageerror", (error) => errors.push(`popup pageerror: ${error.message}`));
  popup.on("console", (message) => {
    if (message.type() === "error") errors.push(`popup console: ${message.text()}`);
  });
  await popup.goto(`chrome-extension://${extensionId}/popup/index.html`);
  await popup.waitForSelector("ldcn-bookmark-form.bookmark-form", { timeout: 5000 });
  assert.equal(await popup.title(), "linkding-cn");

  const overlayConfig = await popup.evaluate(() =>
    chrome.runtime.sendMessage({ type: "ldcn:overlay-config" }),
  );
  assert.equal(typeof overlayConfig?.placeholder, "string");
  assert(Array.isArray(overlayConfig?.instances));

  const noInstanceSearch = await popup.evaluate(() =>
    chrome.runtime.sendMessage({ type: "ldcn:search", query: "example" }),
  );
  assert.deepEqual(noInstanceSearch, [], "未配置实例时搜索应返回空数组");

  await popup.evaluate(() => {
    const script = document.createElement("script");
    script.src = chrome.runtime.getURL("search-overlay.js");
    document.head.append(script);
  });
  await popup.waitForSelector("#ldcn-search-overlay", { state: "attached", timeout: 5000 });

  const options = await context.newPage();
  options.on("pageerror", (error) => errors.push(`options pageerror: ${error.message}`));
  options.on("console", (message) => {
    if (message.type() === "error") errors.push(`options console: ${message.text()}`);
  });
  await options.goto(`chrome-extension://${extensionId}/options/index.html`);
  await options.waitForSelector("ldcn-options.settings-page", { timeout: 5000 });
  const sectionCount = await options.locator(".settings-section").count();
  assert.equal(sectionCount, 6, "设置页分区数量不对");

  // 快捷键区展示三条命令，静默收藏不能漏
  await options.locator('[data-section="shortcuts"]').click();
  const shortcutKeys = await options
    .locator("#section-shortcuts .settings-shortcut-key")
    .allTextContents();
  assert.equal(shortcutKeys.length, 3, "快捷键数量不对");
  assert(
    shortcutKeys.every((key) => key.trim().length > 0),
    "快捷键展示里有未设置项",
  );

  // 目录跳转：最后两个分区无法顶到视口顶部时，点击后的高亮不能被 scrollspy 抢回去。
  for (const section of ["shortcuts", "about"]) {
    await options.locator(`[data-section="${section}"]`).click();
    await options.waitForTimeout(1000);
    const active = await options
      .locator(".settings-directory-link.is-active")
      .getAttribute("data-section");
    assert.equal(active, section, `目录跳转后高亮错误：${section}`);
  }

  // 浮层滚轮不能把页面带着滚：先测非列表区域，再测列表滚到底。
  await options.evaluate(() => scrollTo(0, 200));
  await options.evaluate(() => {
    const script = document.createElement("script");
    script.src = chrome.runtime.getURL("search-overlay.js");
    document.head.append(script);
  });
  await options.waitForSelector("#ldcn-search-overlay", { state: "attached" });
  await options.waitForTimeout(300);
  const overlay = options.locator("#ldcn-search-overlay");
  const scrollBefore = await options.evaluate(() => scrollY);
  const panelBox = await overlay.locator(".panel").boundingBox();
  assert(panelBox, "搜索浮层没有布局");
  await options.mouse.move(panelBox.x + panelBox.width / 2, panelBox.y + panelBox.height / 2);
  await options.mouse.wheel(0, 500);
  await options.waitForTimeout(200);
  assert.equal(await options.evaluate(() => scrollY), scrollBefore, "浮层空白区滚轮透传了");

  await options.evaluate(() => {
    const results = document
      .querySelector("#ldcn-search-overlay")
      ?.shadowRoot?.querySelector(".results");
    if (!results) return;
    results.hidden = false;
    for (let index = 0; index < 50; index += 1) {
      const row = document.createElement("div");
      row.className = "item";
      row.textContent = `row ${index}`;
      results.append(row);
    }
    results.scrollTop = results.scrollHeight;
  });
  const resultsBox = await overlay.locator(".results").boundingBox();
  assert(resultsBox, "结果列表没有布局");
  await options.mouse.move(
    resultsBox.x + resultsBox.width / 2,
    resultsBox.y + resultsBox.height / 2,
  );
  await options.mouse.wheel(0, 100);
  await options.waitForTimeout(200);
  assert.equal(await options.evaluate(() => scrollY), scrollBefore, "结果列表到底后滚轮透传了");

  // 全局单例：两个标签页的浮层共享输入、结果和关闭动作。
  // popup 早前注入的浮层一直没关，options 这次打开应该直接看到同一份状态。
  const popupOverlay = popup.locator("#ldcn-search-overlay");
  const optionsOverlay = options.locator("#ldcn-search-overlay");
  assert.equal(await popupOverlay.count(), 1, "popup 的浮层不见了");
  assert.equal(await optionsOverlay.count(), 1, "options 的浮层不见了");
  await optionsOverlay.locator(".search-input").fill("shared query");
  await options.waitForTimeout(250);
  assert.equal(
    await popupOverlay.locator(".search-input").inputValue(),
    "shared query",
    "另一个标签页没有同步输入中的查询词",
  );
  await optionsOverlay.locator(".search-input").press("Enter");
  await options.waitForTimeout(300);
  assert.equal(
    await popupOverlay.locator(".search-input").inputValue(),
    "shared query",
    "搜索结果没有同步到另一个标签页",
  );

  // 从第三个标签页更新共享状态，两个已经打开的浮层都应拿到结果和分类。
  const driver = await context.newPage();
  await driver.goto(`chrome-extension://${extensionId}/options/index.html`);
  await driver.evaluate(async () => {
    await chrome.runtime.sendMessage({ type: "ldcn:search-session-open" });
    await chrome.runtime.sendMessage({
      type: "ldcn:search-session-update",
      state: {
        instanceId: "",
        inputValue: "shared query",
        lastQuery: "shared query",
        pending: false,
        mode: "search",
        bundleId: 7,
        bundleName: "Work",
        results: [
          { title: "Shared result", url: "https://example.com/shared", tags: "", favicon: null },
        ],
        sections: [{ title: "Results", from: 0 }],
        openedCount: 0,
        hasMore: false,
        activeIndex: 0,
        pinnedSearches: [],
        recentSearches: [],
      },
    });
  });
  await options.waitForTimeout(300);
  assert.equal(await optionsOverlay.locator(".item").count(), 1, "options 没有收到结果");
  assert.equal(await popupOverlay.locator(".item").count(), 1, "popup 没有收到结果");
  assert.equal(
    await optionsOverlay.locator(".bundle-name").textContent(),
    "Work",
    "options 没有同步分类",
  );
  assert.equal(
    await popupOverlay.locator(".bundle-name").textContent(),
    "Work",
    "popup 没有同步分类",
  );
  await driver.close();

  // 任意一个浮层关闭，另一个也应关闭（这里从后打开的 options 发起）。
  await optionsOverlay.evaluate((host) => host.dispatchEvent(new Event("ldcn:overlay-close")));
  await options.waitForTimeout(400);
  assert.equal(await options.locator("#ldcn-search-overlay").count(), 0, "主动关闭的浮层没关");
  assert.equal(
    await popup.locator("#ldcn-search-overlay").count(),
    0,
    "另一个标签页的浮层没有跟着关闭",
  );

  const injectOverlay = async (page) => {
    await page.evaluate(() => {
      if (document.querySelector("#ldcn-search-overlay")) return;
      const script = document.createElement("script");
      script.src = chrome.runtime.getURL("search-overlay.js");
      document.head.append(script);
    });
    await page.waitForSelector("#ldcn-search-overlay", { state: "attached" });
  };

  const closeOverlay = async (page) => {
    await page
      .locator("#ldcn-search-overlay")
      .evaluate((host) => host.dispatchEvent(new Event("ldcn:overlay-close")));
    await page.waitForSelector("#ldcn-search-overlay", { state: "detached" });
  };

  // 「从不」：关掉后重新打开应回到空搜索。
  await injectOverlay(options);
  assert.equal(
    await options.locator("#ldcn-search-overlay").locator(".search-input").inputValue(),
    "",
    "「从不」仍恢复了旧查询词",
  );
  await closeOverlay(options);

  // 「总是」：关闭前的查询词和结果（这里没有实例，只有查询词）应被恢复。
  await options.evaluate(async () => {
    const current = (await chrome.storage.local.get("ldcn.config"))["ldcn.config"] ?? {};
    await chrome.storage.local.set({
      "ldcn.config": { ...current, searchRetention: "always" },
    });
  });
  await injectOverlay(options);
  const retainedInput = options.locator("#ldcn-search-overlay").locator(".search-input");
  await retainedInput.fill("retained search");
  await retainedInput.press("Enter");
  await options.waitForTimeout(300);
  await closeOverlay(options);
  await options.waitForTimeout(300);
  await injectOverlay(options);
  assert.equal(
    await options.locator("#ldcn-search-overlay").locator(".search-input").inputValue(),
    "retained search",
    "「总是」没有恢复查询词",
  );

  // 关闭前已经清空输入框：下次打开不能再把旧搜索翻出来。
  await options.locator("#ldcn-search-overlay").locator(".search-input").fill("");
  await options.waitForTimeout(300);
  await closeOverlay(options);
  await options.waitForTimeout(300);
  await injectOverlay(options);
  assert.equal(
    await options.locator("#ldcn-search-overlay").locator(".search-input").inputValue(),
    "",
    "清空后重新打开又恢复了旧查询词",
  );
  await closeOverlay(options);
  await options.waitForTimeout(300);

  // 「限时」：关闭后超过设定秒数再打开，不应恢复。
  await options.evaluate(async () => {
    const current = (await chrome.storage.local.get("ldcn.config"))["ldcn.config"] ?? {};
    await chrome.storage.local.set({
      "ldcn.config": { ...current, searchRetention: "timed", searchRetentionSeconds: 1 },
    });
  });
  await injectOverlay(options);
  const timedInput = options.locator("#ldcn-search-overlay").locator(".search-input");
  await timedInput.fill("timed search");
  await timedInput.press("Enter");
  await options.waitForTimeout(300);
  await closeOverlay(options);
  await options.waitForTimeout(1400);
  await injectOverlay(options);
  assert.equal(
    await options.locator("#ldcn-search-overlay").locator(".search-input").inputValue(),
    "",
    "「限时」到期后仍恢复了旧查询词",
  );
  await closeOverlay(options);
  await options.waitForTimeout(300);

  // 点击结果打开网页后，搜索浮层本身不能自动退出。
  await options.evaluate(async () => {
    // 先登记这个标签页为「打开状态」，再写入测试用的共享结果。
    await chrome.runtime.sendMessage({ type: "ldcn:search-session-open" });
    await chrome.runtime.sendMessage({
      type: "ldcn:search-session-update",
      state: {
        instanceId: "",
        inputValue: "click test",
        lastQuery: "click test",
        pending: false,
        mode: "search",
        bundleId: null,
        bundleName: "",
        results: [{ title: "Example", url: "https://example.com", tags: "", favicon: null }],
        sections: [],
        openedCount: 0,
        hasMore: false,
        activeIndex: 0,
        pinnedSearches: [],
        recentSearches: [],
      },
    });
  });
  await injectOverlay(options);
  await options.locator("#ldcn-search-overlay").locator(".item").click();
  await options.waitForTimeout(400);
  assert.equal(
    await options.locator("#ldcn-search-overlay").count(),
    1,
    "点击搜索结果后浮层自动退出了",
  );

  // + / - 存在性条件：候选只来自已知维度，选中后插入的是 +tag 这种完整条件。
  const presenceInput = options.locator("#ldcn-search-overlay").locator(".search-input");
  await presenceInput.fill("+ta");
  await options.waitForTimeout(200);
  const presenceSuggestions = await options
    .locator("#ldcn-search-overlay")
    .locator(".suggest-item")
    .allTextContents();
  assert(
    presenceSuggestions.some((text) => text.includes("+tag")),
    `存在性条件候选缺失：${presenceSuggestions.join(" | ")}`,
  );
  await presenceInput.press("Enter");
  await options.waitForTimeout(200);
  assert.equal(await presenceInput.inputValue(), "+tag ", "存在性条件没有插入完整 token");

  // 搜索专用页：内置页/PDF 这类注入不了浮层的场景改在这里搜。
  // 页面能挂上同一份浮层，浮层收起后这个临时页要自己关掉。
  const searchPage = await context.newPage();
  searchPage.on("pageerror", (error) => errors.push(`search pageerror: ${error.message}`));
  searchPage.on("console", (message) => {
    if (message.type() === "error") errors.push(`search console: ${message.text()}`);
  });
  await searchPage.goto(`chrome-extension://${extensionId}/search/index.html`);
  await searchPage.waitForSelector("#ldcn-search-overlay", { state: "attached", timeout: 5000 });
  assert.equal(
    await searchPage.locator("#ldcn-search-overlay .panel").count(),
    1,
    "搜索专用页没有把浮层面板渲染出来",
  );

  const searchTabId = await worker.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    return tabs.find((tab) => (tab.url ?? "").includes("/search/index.html"))?.id ?? null;
  });
  assert(searchTabId, "搜索专用页没有对应的标签页");

  // 收起时要回到触发它的页面：这里借用最先打开的那个浏览器弹窗页当「原来的标签页」。
  // 特意挑标签栏最左边那个：它和搜索页隔着好几个标签，浏览器默认「选左邻居」不会选到它，
  // 所以这条断言能区分「真的回到触发页」和「碰巧落在相邻标签」。
  const originTabId = await worker.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    return tabs.find((tab) => (tab.url ?? "").includes("/popup/index.html"))?.id ?? null;
  });
  assert(originTabId, "找不到浏览器弹窗页，无法验证收起后的返回位置");
  await worker.evaluate(
    async ({ originTabId, searchTabId }) => {
      // 先切到搜索页，模拟「人正站在搜索页上」
      await chrome.tabs.update(searchTabId, { active: true });
      await chrome.storage.session.set({ "ldcn.search-page-origin": { tabId: originTabId } });
    },
    { originTabId, searchTabId },
  );
  // 停在搜索页上再按一次快捷键 = 收起搜索
  await worker.evaluate(
    (tabId) => chrome.tabs.sendMessage(tabId, { type: "ldcn:overlay-toggle" }),
    searchTabId,
  );
  // 页面会自己关掉，所以这里不能再等它，只能用别的页面做计时
  let searchTabStillThere = true;
  for (let attempt = 0; attempt < 20 && searchTabStillThere; attempt += 1) {
    await options.waitForTimeout(100);
    searchTabStillThere = await worker.evaluate(
      async (tabId) => Boolean(await chrome.tabs.get(tabId).catch(() => null)),
      searchTabId,
    );
  }
  assert.equal(searchTabStillThere, false, "浮层收起后搜索专用页没有自己关掉");
  const activeAfterClose = await worker.evaluate(
    async (windowId) => (await chrome.tabs.query({ windowId, active: true }))[0]?.url ?? "",
    await worker.evaluate(async () => (await chrome.tabs.query({}))[0]?.windowId ?? null),
  );
  assert.match(
    activeAfterClose,
    /\/popup\/index\.html$/,
    `收起搜索后没有回到触发它的标签页，当前停在：${activeAfterClose}`,
  );
  // 主题：默认跟随系统；改成深色后设置页立刻变，搜索页与浮层也跟着变，切回跟随系统再恢复
  const themeInputs = (value) => options.locator(`input[name="theme"][value="${value}"]`);
  assert(await themeInputs("auto").isChecked(), "主题默认不是跟随系统");
  await themeInputs("dark").check();
  await options.waitForTimeout(200);
  assert.equal(
    await options.evaluate(() => document.documentElement.dataset.themeResolved),
    "dark",
    "选了深色但设置页没有变深",
  );
  assert.equal(
    await options.evaluate(() =>
      document.querySelector('link[data-theme="dark"]').getAttribute("media"),
    ),
    "all",
    "深色主题表没有被强制打开",
  );
  assert.equal(
    await options.evaluate(() =>
      document.querySelector('link[data-theme="light"]').getAttribute("media"),
    ),
    "not all",
    "浅色主题表没有被关掉",
  );
  const savedTheme = await worker.evaluate(
    async () => (await chrome.storage.local.get("ldcn.config"))["ldcn.config"]?.theme ?? null,
  );
  assert.equal(savedTheme, "dark", "主题选择没有写进配置");

  // 页面内浮层不靠 media 查询：它读配置，把明暗写在宿主节点上
  const themeSearchPage = await context.newPage();
  await themeSearchPage.goto(`chrome-extension://${extensionId}/search/index.html`);
  await themeSearchPage.waitForSelector("#ldcn-search-overlay", { state: "attached" });
  assert.equal(
    await themeSearchPage.evaluate(() => document.documentElement.dataset.themeResolved),
    "dark",
    "搜索页没有跟着配置变深",
  );
  assert.equal(
    await themeSearchPage.evaluate(
      () => document.querySelector("#ldcn-search-overlay").dataset.theme,
    ),
    "dark",
    "浮层没有跟着配置变深",
  );
  // 光看属性不够：深色必须真的落到样式上（面板底色应当换成深色那一档）
  assert.equal(
    await themeSearchPage.evaluate(() => {
      const host = document.querySelector("#ldcn-search-overlay");
      return getComputedStyle(host.shadowRoot.querySelector(".panel")).backgroundColor;
    }),
    "rgb(31, 41, 55)",
    "深色浮层的面板底色没变",
  );
  await themeSearchPage.close();

  // 弹窗也要跟着变
  await popup.reload();
  await popup.waitForSelector("ldcn-bookmark-form.bookmark-form", { timeout: 5000 });
  assert.equal(
    await popup.evaluate(() => document.documentElement.dataset.themeResolved),
    "dark",
    "弹窗没有跟着配置变深",
  );

  // 切回跟随系统：无头浏览器默认是浅色，所以应当回到浅色，浮层也得跟着回到白底
  await themeInputs("auto").check();
  await options.waitForTimeout(200);
  assert.equal(
    await options.evaluate(() => document.documentElement.dataset.themeResolved),
    "light",
    "切回跟随系统后没有按系统明暗回落",
  );
  const lightSearchPage = await context.newPage();
  await lightSearchPage.goto(`chrome-extension://${extensionId}/search/index.html`);
  await lightSearchPage.waitForSelector("#ldcn-search-overlay", { state: "attached" });
  assert.equal(
    await lightSearchPage.evaluate(() => {
      const host = document.querySelector("#ldcn-search-overlay");
      return getComputedStyle(host.shadowRoot.querySelector(".panel")).backgroundColor;
    }),
    "rgb(255, 255, 255)",
    "跟随系统（浅色）时浮层不是浅色面板",
  );
  await lightSearchPage.close();

  for (const page of context.pages()) {
    if (page !== options && page !== popup) await page.close();
  }
  assert.deepEqual(errors, [], `页面运行时有错误：\n${errors.join("\n")}`);
  console.log(
    "E2E smoke 通过：service worker、popup、消息契约、搜索浮层、搜索专用页、主题、设置页",
  );
} finally {
  await context.close();
  rmSync(profile, { recursive: true, force: true });
}
