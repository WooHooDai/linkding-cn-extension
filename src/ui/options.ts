import { LitElement, html, nothing } from "lit";
import { ApiError } from "../core/api.js";
import { apiFor, probeCapabilities } from "../core/capabilities.js";
import {
  DEFAULT_CONFIG,
  createInstance,
  loadConfig,
  normalizeBaseUrl,
  saveConfig,
  type ExtensionConfig,
  type Instance,
  type Language,
  type MetadataSource,
  type SearchRetention,
  type Theme,
  normalizeRetentionSeconds,
} from "../core/config.js";
import { TAG_KERNEL_VERSION } from "../core/kernel.js";
import {
  browser,
  hasAllHostPermissions,
  hasHostPermission,
  requestAllHostPermissions,
  requestHostPermission,
} from "../core/storage.js";
import { applyTheme } from "../core/theme.js";
import type { Capabilities } from "../core/types.js";
import { errorMessage, resolveLang, t } from "../i18n/index.js";
import type { Lang, TranslationKey } from "../i18n/index.js";
import "./tip.js";

interface InstanceStatus {
  kind: "ok" | "error" | "";
  text: string;
}

type ToggleKey =
  "precache" | "runSinglefile" | "autoClose" | "quickTagsAuto" | "defaultUnread" | "defaultShared";

interface OptionsModel {
  config: ExtensionConfig;
  lang: Lang;
  status: Record<string, InstanceStatus>;
  capabilities: Record<string, Capabilities | null>;
  testingId: string | null;
  /** 查看某个实例能力的弹窗 */
  capabilityOf: string | null;
  savedAt: number;
  activeSection: string;
  shortcuts: Array<{ command: string; keys: string }>;
}

const SECTIONS = ["appearance", "metadata", "saving", "instances", "shortcuts", "about"] as const;

export class OptionsPage extends LitElement {
  private model: OptionsModel = {
    config: { ...DEFAULT_CONFIG },
    lang: "zh",
    status: {},
    capabilities: {},
    testingId: null,
    capabilityOf: null,
    savedAt: 0,
    activeSection: "appearance",
    shortcuts: [],
  };

  private saveTimer?: number;
  private savedTimer?: number;
  /** 刚添加的实例：渲染后聚焦它的名称输入框 */
  private focusInstanceId: string | null = null;
  private scrollHandler?: () => void;
  /** 用户一主动滚动就释放目录跳转锁，别让 scrollspy 等 2.5 秒定时器 */
  private userScrollHandler?: () => void;
  private pageHideHandler?: () => void;
  /** 目录点击后的短暂锁定，避免平滑滚动期间 scrollspy 把高亮抢回去 */
  private jumpTarget: string | null = null;
  private jumpTimer?: number;

  createRenderRoot() {
    return this;
  }

  firstUpdated() {
    this.classList.add("settings-page");
    void this.init();
  }

  connectedCallback() {
    super.connectedCallback();
    // 关标签页/切走时把还在防抖里的编辑落盘
    this.pageHideHandler = () => {
      if (this.saveTimer) void this.flush();
    };
    window.addEventListener("pagehide", this.pageHideHandler);
    window.addEventListener("beforeunload", this.pageHideHandler);
    document.addEventListener("visibilitychange", this.refreshShortcuts);
    this.scrollHandler = () => {
      // 目录点击引发的是程序化滚动；短暂锁住点击项，避免 scrollspy 在尾帧抢回去。
      if (this.jumpTarget) return;
      this.syncActiveSection();
    };
    window.addEventListener("scroll", this.scrollHandler, { passive: true });
    window.addEventListener("resize", this.scrollHandler);

    this.userScrollHandler = () => {
      if (!this.jumpTarget) return;
      this.jumpTarget = null;
      if (this.jumpTimer) clearTimeout(this.jumpTimer);
      this.syncActiveSection();
    };
    window.addEventListener("wheel", this.userScrollHandler, { passive: true });
    window.addEventListener("touchstart", this.userScrollHandler, { passive: true });
    window.addEventListener("pointerdown", this.userScrollHandler);
    window.addEventListener("keydown", this.userScrollHandler);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    if (this.pageHideHandler) {
      window.removeEventListener("pagehide", this.pageHideHandler);
      window.removeEventListener("beforeunload", this.pageHideHandler);
      document.removeEventListener("visibilitychange", this.refreshShortcuts);
    }
    if (this.scrollHandler) {
      window.removeEventListener("scroll", this.scrollHandler);
      window.removeEventListener("resize", this.scrollHandler);
    }
    if (this.userScrollHandler) {
      window.removeEventListener("wheel", this.userScrollHandler);
      window.removeEventListener("touchstart", this.userScrollHandler);
      window.removeEventListener("pointerdown", this.userScrollHandler);
      window.removeEventListener("keydown", this.userScrollHandler);
    }
    if (this.jumpTimer) clearTimeout(this.jumpTimer);
  }

  private setModel(patch: Partial<OptionsModel>) {
    this.model = { ...this.model, ...patch };
    this.requestUpdate();
  }

  updated() {
    // 标签页标题跟随语言切换（静态 HTML 里只写了中文）
    const { lang } = this.model;
    document.title = `${t("options.title", lang)} · linkding-cn`;
    document.documentElement.lang = lang === "en" ? "en" : "zh-CN";

    if (this.model.capabilityOf) {
      const dialog = this.querySelector<HTMLElement>(".modal-container.settings-modal");
      if (dialog && !dialog.contains(document.activeElement)) {
        dialog.setAttribute("tabindex", "-1");
        dialog.focus();
      }
    }

    const id = this.focusInstanceId;
    if (!id) return;
    this.focusInstanceId = null;
    const input = this.querySelector<HTMLInputElement>(`#instance-name-${id}`);
    input?.focus();
    input?.select();
  }

  private patchConfig(patch: Partial<ExtensionConfig>) {
    const config = { ...this.model.config, ...patch };
    this.setModel({
      config,
      // 语言改了要立刻按新语言渲染
      lang: patch.language ? resolveLang(patch.language) : this.model.lang,
    });
  }

  async init() {
    const config = await loadConfig();
    applyTheme(config.theme);
    this.setModel({ config, lang: resolveLang(config.language) });
    void this.probeActive();
    void this.loadShortcuts();
  }

  /**
   * 只探当前实例：打开设置页不该对每个实例都发一次请求
   * （缺少声明时能力探测会更慢）。其它实例按「测试」再探。
   */
  private async probeActive() {
    const instance = this.model.config.instances.find(
      (item) => item.id === this.model.config.activeInstanceId,
    );
    if (!instance?.baseUrl || !instance.token) return;
    try {
      const capabilities = await probeCapabilities(await apiFor(instance), instance);
      this.setModel({
        capabilities: { ...this.model.capabilities, [instance.id]: capabilities },
      });
    } catch {
      /* 未授权/离线：等用户点测试 */
    }
  }

  /** 当前生效的快捷键（浏览器管理，扩展只读） */
  private async loadShortcuts() {
    try {
      const commands = await browser().commands.getAll();
      // getAll() 偶尔拿不到 _execute_action 的实际绑定（尤其刚重载扩展时），
      // 这时回落到 manifest 里的默认键，总比显示「未设置」准确
      const manifestCommands =
        (browser().runtime.getManifest?.() as { commands?: Record<string, any> })?.commands ?? {};
      const find = (name: string) => {
        const entry = commands?.find((item: { name?: string }) => item.name === name);
        // 命令存在就按浏览器返回的值：空字符串代表用户已清除，别拿 manifest 默认值盖回去
        if (entry) return entry.shortcut ?? "";
        return manifestCommands?.[name]?.suggested_key?.default ?? "";
      };
      this.setModel({
        shortcuts: ["_execute_action", "search-bookmarks", "silent-bookmark"].map((command) => ({
          command,
          keys: find(command),
        })),
      });
    } catch {
      this.setModel({ shortcuts: [] });
    }
  }

  /** 从浏览器改完键回来，重新读一次 */
  private readonly refreshShortcuts = () => {
    if (document.visibilityState === "visible") void this.loadShortcuts();
  };

  private openShortcutSettings() {
    const firefox = /firefox/i.test(navigator.userAgent);
    void browser().tabs.create({
      url: firefox ? "about:addons" : "chrome://extensions/shortcuts",
    });
  }

  private isUrlFocused(id: string): boolean {
    const active = document.activeElement as HTMLElement | null;
    return active?.dataset?.instanceUrl === id;
  }

  private normalizeUrl(input: string): string | null {
    try {
      return normalizeBaseUrl(input);
    } catch {
      return null;
    }
  }

  private setStatus(id: string, status: InstanceStatus) {
    this.setModel({ status: { ...this.model.status, [id]: status } });
  }

  private persist(delay = 0) {
    if (this.saveTimer) window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => void this.flush(), delay);
  }

  private async flush() {
    // 地址统一规范化后落盘；正在编辑的那个输入框跳过，避免边打字边被补全成 https://
    const instances = this.model.config.instances.map((instance) => {
      if (!instance.baseUrl.trim() || this.isUrlFocused(instance.id)) return instance;
      const normalized = this.normalizeUrl(instance.baseUrl);
      return normalized ? { ...instance, baseUrl: normalized } : instance;
    });

    const saved = await saveConfig({ ...this.model.config, instances });
    // 写盘期间用户可能又改了：有排队中的写入就保留本地状态，只显示「已保存」
    if (this.saveTimer) {
      this.setModel({ savedAt: Date.now() });
    } else {
      this.setModel({ config: saved, savedAt: Date.now() });
    }
    if (this.savedTimer) window.clearTimeout(this.savedTimer);
    this.savedTimer = window.setTimeout(() => this.setModel({ savedAt: 0 }), 2400);
  }

  // ---------- 实例操作 ----------

  /** 添加实例：直接接在列表末尾，并把光标放到它的名称上 */
  private async addInstance() {
    const instances = this.model.config.instances;
    const instance = createInstance(instances);
    this.patchConfig({
      instances: [...instances, instance],
      // 第一个实例自动成为当前实例；之后添加的不抢当前选择
      activeInstanceId: this.model.config.activeInstanceId || instance.id,
    });
    this.focusInstanceId = instance.id;
    this.requestUpdate();
    await this.flush();

    // 顺手要一次「所有站点」的访问权限（点击「添加」就是手势）：
    // 拿到之后新实例不用先点测试也能直接用。拒绝就继续保持按实例授权。
    if (!(await hasAllHostPermissions())) {
      void requestAllHostPermissions();
    }
  }

  private patchInstance(id: string, patch: Partial<Instance>, delay = 600) {
    const instances = this.model.config.instances.map((item) =>
      item.id === id ? { ...item, ...patch } : item,
    );

    // 禁用掉正在使用的实例时，把「当前实例」交给下一个可用的，避免角标/预取没有目标
    let activeInstanceId = this.model.config.activeInstanceId;
    if (patch.enabled === false && id === activeInstanceId) {
      const next = instances.find(
        (item) => item.id !== id && item.enabled !== false && item.baseUrl && item.token,
      );
      activeInstanceId = next?.id ?? activeInstanceId;
    }

    this.patchConfig({ instances, activeInstanceId });
    this.persist(delay);
  }

  private copyInstance(instance: Instance) {
    const names = new Set(this.model.config.instances.map((item) => item.name));
    let name = `${instance.name} 副本`;
    let index = 2;
    while (names.has(name)) {
      name = `${instance.name} 副本 ${index}`;
      index += 1;
    }
    const copy: Instance = { ...instance, id: createInstance([]).id, name };
    this.patchConfig({ instances: [...this.model.config.instances, copy] });
    this.persist();
  }

  private removeInstance(id: string) {
    const instances = this.model.config.instances.filter((item) => item.id !== id);
    this.patchConfig({
      instances,
      activeInstanceId:
        this.model.config.activeInstanceId === id
          ? (instances[0]?.id ?? "")
          : this.model.config.activeInstanceId,
    });
    this.persist();
  }

  private setActive(id: string) {
    this.patchConfig({ activeInstanceId: id });
    this.persist();
    // 能力表跟着当前实例走：切过去就重新探一次（失败静默）
    void this.probeActive();
  }

  private async test(instance: Instance) {
    const normalized = this.normalizeUrl(instance.baseUrl);
    if (!normalized || !instance.token) {
      this.setStatus(instance.id, {
        kind: "error",
        text: t("error.notConfigured", this.model.lang),
      });
      return;
    }

    // 首次使用必须先拿到该域名的访问权限，否则 fetch 会被浏览器直接拦掉（表现为「连接不上实例」）
    if (!(await hasHostPermission(normalized))) {
      const granted = await requestHostPermission(normalized);
      if (!granted) {
        this.setStatus(instance.id, {
          kind: "error",
          text: t("options.grantDenied", this.model.lang),
        });
        return;
      }
    }

    this.setModel({ testingId: instance.id });
    try {
      const target = { ...instance, baseUrl: normalized };
      const capabilities = await probeCapabilities(await apiFor(target), target, {
        force: true,
      });
      this.setModel({
        testingId: null,
        capabilities: { ...this.model.capabilities, [instance.id]: capabilities },
      });
      this.setStatus(instance.id, { kind: "ok", text: t("options.testOk", this.model.lang) });
    } catch (error) {
      this.setModel({ testingId: null });
      this.setStatus(instance.id, {
        kind: "error",
        text:
          error instanceof ApiError
            ? errorMessage(error.status, this.model.lang)
            : t("error.unknown", this.model.lang),
      });
    }
  }

  private armJumpRelease(delay: number) {
    if (this.jumpTimer) clearTimeout(this.jumpTimer);
    this.jumpTimer = window.setTimeout(() => {
      this.jumpTarget = null;
    }, delay);
  }

  private syncActiveSection() {
    // 点击目录后的平滑滚动不能被 scrollspy 中途覆盖；等滚动结束再交还控制权。
    if (this.jumpTarget) return;

    const doc = document.documentElement;
    const scrollable = doc.scrollHeight > window.innerHeight + 2;
    const atBottom = scrollable && window.scrollY + window.innerHeight >= doc.scrollHeight - 2;
    let current: string = SECTIONS[0];

    // 最后一个分区无法顶到视口顶部时，仍然高亮最后一个目录项。
    if (atBottom) {
      current = SECTIONS[SECTIONS.length - 1];
    } else {
      for (const id of SECTIONS) {
        const section = this.querySelector<HTMLElement>(`#section-${id}`);
        if (!section) continue;
        if (section.getBoundingClientRect().top <= 120) current = id;
      }
    }

    if (current !== this.model.activeSection) this.setModel({ activeSection: current });
  }

  private jumpTo(id: string) {
    const section = this.querySelector<HTMLElement>(`#section-${id}`);
    if (!section) return;

    this.jumpTarget = id;
    // 用定时器释放锁，而不是依赖 scrollend：滚动尾帧可能晚于 scrollend 到达，
    // 会在已经滚到底时把高亮抢成最后一个分区。定时器保证用户之后手动滚动仍会更新。
    this.armJumpRelease(2500);

    section.scrollIntoView({ behavior: "smooth", block: "start" });
    this.setModel({ activeSection: id });
  }

  // ---------- 渲染 ----------

  private tip(text: string) {
    return html`<ldcn-tip .text=${text}></ldcn-tip>`;
  }

  private renderSwitch(key: ToggleKey, label: TranslationKey, hint: TranslationKey) {
    const lang = this.model.lang;
    return html`
      <div class="settings-row">
        <div class="settings-copy">
          <div class="settings-label-row">
            <span class="settings-label">${t(label, lang)}</span>
            ${this.tip(t(hint, lang))}
          </div>
        </div>
        <div class="settings-control">
          <label class="form-switch settings-switch">
            <input
              id="opt-toggle-${key}"
              type="checkbox"
              .checked=${this.model.config[key]}
              @change=${(event: Event) => {
                this.patchConfig({ [key]: (event.target as HTMLInputElement).checked });
                this.persist();
              }}
            />
            <i class="form-icon"></i>
          </label>
        </div>
      </div>
    `;
  }

  /** 区域一：界面 */
  private renderAppearanceSection() {
    const { config, lang } = this.model;
    return html`
      <div class="settings-card">
        <div class="settings-row">
          <div class="settings-copy">
            <div class="settings-label-row">
              <span class="settings-label">${t("options.language", lang)}</span>
            </div>
          </div>
          <div class="settings-control">
            ${this.renderSegmented<Language>(
              "language",
              config.language,
              [
                { value: "auto", label: t("options.languageAuto", lang) },
                { value: "zh", label: "简体中文" },
                { value: "en", label: "English" },
              ],
              (value) => {
                this.patchConfig({ language: value });
                this.persist();
              },
            )}
          </div>
        </div>

        <div class="settings-row">
          <div class="settings-copy">
            <div class="settings-label-row">
              <span class="settings-label">${t("options.theme", lang)}</span>
              ${this.tip(t("options.themeHint", lang))}
            </div>
          </div>
          <div class="settings-control">
            ${this.renderSegmented<Theme>(
              "theme",
              config.theme,
              [
                { value: "auto", label: t("options.themeAuto", lang) },
                { value: "light", label: t("options.themeLight", lang) },
                { value: "dark", label: t("options.themeDark", lang) },
              ],
              (value) => {
                this.patchConfig({ theme: value });
                // 选了就立刻生效，不用刷新页面
                applyTheme(value);
                this.persist();
              },
            )}
          </div>
        </div>
      </div>
    `;
  }

  /** 区域二：元数据与标签 */
  private renderMetadataSection() {
    const { config, lang } = this.model;
    return html`
      <div class="settings-card">
        <div class="settings-row">
          <div class="settings-copy">
            <div class="settings-label-row">
              <span class="settings-label">${t("options.metadataSource", lang)}</span>
              ${this.tip(t("options.metadataSourceHint", lang))}
            </div>
          </div>
          <div class="settings-control">
            ${this.renderSegmented<MetadataSource>(
              "metadata-source",
              config.metadataSource,
              [
                { value: "server", label: t("options.metadataServer", lang) },
                { value: "browser", label: t("options.metadataBrowser", lang) },
              ],
              (value) => {
                this.patchConfig({ metadataSource: value });
                this.persist();
              },
            )}
          </div>
        </div>

        ${this.renderSwitch("defaultUnread", "options.defaultUnread", "options.defaultUnreadHint")}
        ${this.renderSwitch("defaultShared", "options.defaultShared", "options.defaultSharedHint")}

        <div class="settings-row">
          <div class="settings-copy">
            <div class="settings-label-row">
              <label class="settings-label" for="opt-quick-tags">
                ${t("options.quickTags", lang)}
              </label>
              ${this.tip(t("options.quickTagsHint", lang))}
            </div>
          </div>
          <div class="settings-control">
            <input
              id="opt-quick-tags"
              class="form-input settings-input-narrow"
              type="text"
              placeholder=${t("options.quickTagsPlaceholder", lang)}
              .value=${config.quickTags}
              @input=${(event: Event) => {
                this.patchConfig({ quickTags: (event.target as HTMLInputElement).value });
                this.persist(600);
              }}
            />
          </div>
        </div>

        ${this.renderSwitch("quickTagsAuto", "options.quickTagsAuto", "options.quickTagsAutoHint")}
        ${this.renderSwitch("runSinglefile", "options.runSinglefile", "options.runSinglefileHint")}
      </div>
    `;
  }

  /** 区域三：保存行为 */
  private renderSavingSection() {
    const { config, lang } = this.model;
    return html`
      <div class="settings-card">
        ${this.renderSwitch("precache", "options.precache", "options.precacheHint")}
        ${this.renderSwitch("autoClose", "options.autoClose", "options.autoCloseHint")}
        ${
          config.autoClose
            ? html`
                <div class="settings-row">
                  <div class="settings-copy">
                    <div class="settings-label-row">
                      <label class="settings-label" for="opt-auto-close-delay">
                        ${t("options.autoCloseDelay", lang)}
                      </label>
                      ${this.tip(t("options.autoCloseDelayHint", lang))}
                    </div>
                  </div>
                  <div class="settings-control">
                    <input
                      id="opt-auto-close-delay"
                      class="form-input settings-input-narrow"
                      type="number"
                      min="0"
                      max="5000"
                      step="100"
                      .value=${String(config.autoCloseDelay)}
                      @input=${(event: Event) => {
                        const value = Number((event.target as HTMLInputElement).value);
                        this.patchConfig({
                          autoCloseDelay: Number.isFinite(value)
                            ? Math.min(5000, Math.max(0, value))
                            : 0,
                        });
                        this.persist(600);
                      }}
                    />
                  </div>
                </div>
              `
            : nothing
        }
        ${this.renderSearchRetention()}
      </div>
    `;
  }

  private renderSearchRetention() {
    const { config, lang } = this.model;
    return html`
      <div class="settings-row">
        <div class="settings-copy">
          <div class="settings-label-row">
            <span class="settings-label">${t("options.searchRetention", lang)}</span>
            ${this.tip(t("options.searchRetentionHint", lang))}
          </div>
        </div>
        <div class="settings-control">
          ${this.renderSegmented<SearchRetention>(
            "search-retention",
            config.searchRetention,
            [
              { value: "never", label: t("options.searchRetentionNever", lang) },
              { value: "always", label: t("options.searchRetentionAlways", lang) },
              { value: "timed", label: t("options.searchRetentionTimed", lang) },
            ],
            (value) => {
              this.patchConfig({ searchRetention: value });
              this.persist();
            },
          )}
        </div>
      </div>
      ${
        config.searchRetention === "timed"
          ? html`
              <div class="settings-row">
                <div class="settings-copy">
                  <div class="settings-label-row">
                    <label class="settings-label" for="opt-search-retention-seconds">
                      ${t("options.searchRetentionSeconds", lang)}
                    </label>
                    ${this.tip(t("options.searchRetentionSecondsHint", lang))}
                  </div>
                </div>
                <div class="settings-control">
                  <input
                    id="opt-search-retention-seconds"
                    class="form-input settings-input-seconds"
                    type="number"
                    min="1"
                    max="86400"
                    step="1"
                    inputmode="numeric"
                    .value=${String(config.searchRetentionSeconds)}
                    @input=${(event: Event) => {
                      const raw = (event.target as HTMLInputElement).value;
                      if (!raw) return;
                      this.patchConfig({
                        searchRetentionSeconds: normalizeRetentionSeconds(raw),
                      });
                      this.persist(600);
                    }}
                    @change=${(event: Event) => {
                      const input = event.target as HTMLInputElement;
                      const seconds = normalizeRetentionSeconds(input.value);
                      input.value = String(seconds);
                      this.patchConfig({ searchRetentionSeconds: seconds });
                      this.persist();
                    }}
                  />
                  <span class="settings-unit"
                    >${t("options.searchRetentionSecondsUnit", lang)}</span
                  >
                </div>
              </div>
            `
          : nothing
      }
    `;
  }

  private renderSegmented<T extends string>(
    name: string,
    value: T,
    options: Array<{ value: T; label: string }>,
    onChange: (value: T) => void,
  ) {
    return html`
      <div class="settings-segmented">
        ${options.map(
          (option) => html`
            <label class="settings-segmented-option">
              <input
                type="radio"
                name=${name}
                value=${option.value}
                .checked=${value === option.value}
                @change=${() => onChange(option.value)}
              />
              <span>${option.label}</span>
            </label>
          `,
        )}
      </div>
    `;
  }

  private renderInstanceRow(instance: Instance) {
    const { lang, status, capabilities, config } = this.model;
    const state = status[instance.id];
    const hasCapabilities = Boolean(capabilities[instance.id]);
    const enabled = instance.enabled !== false;

    return html`
      <div class="instance-row ${enabled ? "" : "is-disabled"}">
        <div class="instance-row-head">
          <label class="instance-radio" title=${t("options.instanceCurrent", lang)}>
            <input
              type="radio"
              name="active-instance"
              .checked=${instance.id === config.activeInstanceId}
              @change=${() => this.setActive(instance.id)}
            />
          </label>
          <div class="instance-row-actions">
            <button type="button" class="btn btn-link" @click=${() => this.copyInstance(instance)}>
              ${t("options.copy", lang)}
            </button>
            <button
              type="button"
              class="btn btn-link instance-remove"
              @click=${() => this.removeInstance(instance.id)}
            >
              ${t("options.remove", lang)}
            </button>
            <label
              class="form-switch instance-enabled"
              title=${enabled ? t("options.enabled", lang) : t("options.disabled", lang)}
            >
              <input
                type="checkbox"
                .checked=${enabled}
                @change=${(event: Event) =>
                  this.patchInstance(
                    instance.id,
                    { enabled: (event.target as HTMLInputElement).checked },
                    0,
                  )}
              />
              <i class="form-icon"></i>
            </label>
          </div>
        </div>

        <label class="instance-field">
          <span>${t("options.instanceName", lang)}</span>
          <input
            id="instance-name-${instance.id}"
            class="form-input instance-name"
            type="text"
            placeholder=${t("options.instanceNamePlaceholder", lang)}
            .value=${instance.name}
            @input=${(event: Event) =>
              this.patchInstance(instance.id, { name: (event.target as HTMLInputElement).value })}
          />
        </label>

        <label class="instance-field">
          <span>${t("options.baseUrl", lang)}</span>
          <input
            class="form-input"
            type="text"
            placeholder="https://linkding.example.com"
            data-instance-url=${instance.id}
            .value=${instance.baseUrl}
            @input=${(event: Event) =>
              this.patchInstance(instance.id, {
                baseUrl: (event.target as HTMLInputElement).value,
              })}
            @change=${(event: Event) => {
              // 失焦时补全协议并去掉尾部斜杠，落盘的就是能直接用的地址
              const raw = (event.target as HTMLInputElement).value;
              const normalized = this.normalizeUrl(raw);
              if (normalized && normalized !== raw) {
                this.patchInstance(instance.id, { baseUrl: normalized }, 0);
              }
            }}
          />
        </label>

        <label class="instance-field">
          <span>${t("options.token", lang)}</span>
          <input
            class="form-input"
            type="password"
            placeholder="Token"
            .value=${instance.token}
            @input=${(event: Event) =>
              this.patchInstance(instance.id, { token: (event.target as HTMLInputElement).value })}
          />
        </label>

        <div class="instance-row-footer">
          ${
            state?.text
              ? html`<span
                  class="instance-status ${state.kind === "ok" ? "text-success" : "text-error"}"
                >
                  ${state.text}
                </span>`
              : html`<span></span>`
          }
          <div class="instance-row-footer-actions">
            ${
              hasCapabilities
                ? html`<button
                    type="button"
                    class="btn btn-link"
                    @click=${() => this.setModel({ capabilityOf: instance.id })}
                  >
                    ${t("options.capabilities", lang)}
                  </button>`
                : nothing
            }
            <button
              type="button"
              class="btn btn-sm"
              ?disabled=${this.model.testingId === instance.id}
              @click=${() => this.test(instance)}
            >
              ${
                this.model.testingId === instance.id
                  ? t("options.testing", lang)
                  : t("options.test", lang)
              }
            </button>
          </div>
        </div>
      </div>
    `;
  }

  private renderInstanceSection() {
    const { config, lang } = this.model;
    return html`
      ${
        config.instances.length
          ? html`<div class="instance-list">
              ${config.instances.map((instance) => this.renderInstanceRow(instance))}
            </div>`
          : html`
              <div class="instance-empty">
                <div class="instance-empty-title">${t("options.emptyHint", lang)}</div>
              </div>
            `
      }
    `;
  }

  private capabilityRows(caps: Capabilities) {
    const lang = this.model.lang;
    const flag = (value: boolean) =>
      value
        ? html`<span class="capability-flag is-yes" title=${t("options.capabilityYes", lang)}
            >✓</span
          >`
        : html`<span class="capability-flag is-no" title=${t("options.capabilityNo", lang)}
            >✕</span
          >`;

    return [
      {
        label: t("options.capabilityMeta", lang),
        value: flag(caps.metaAvailable),
        hint: t("options.capabilityMetaHint", lang),
      },
      {
        label: t("options.capabilityPinyin", lang),
        value: flag(caps.pinyinTags),
        hint: t("options.capabilityPinyinHint", lang),
      },
      {
        label: t("options.capabilityAutoTags", lang),
        value: flag(caps.autoTagsInCheck),
        hint: t("options.capabilityAutoTagsHint", lang),
      },
      {
        label: t("options.capabilityDisableAutoTags", lang),
        value: flag(caps.disableAutoTags),
        hint: t("options.capabilityDisableAutoTagsHint", lang),
      },
      {
        label: t("options.capabilityAuthor", lang),
        value: flag(caps.author),
        hint: t("options.capabilityAuthorHint", lang),
      },
      {
        label: t("options.capabilityPreview", lang),
        value: flag(caps.previewImageRemoteUrl),
        hint: t("options.capabilityPreviewHint", lang),
      },
      {
        label: t("options.capabilityTrash", lang),
        value: flag(caps.trash),
        hint: t("options.capabilityTrashHint", lang),
      },
      {
        label: t("options.capabilityArchive", lang),
        value: flag(caps.archive),
        hint: t("options.capabilityArchiveHint", lang),
      },
      {
        label: t("options.capabilityBundles", lang),
        value: flag(caps.bundles),
        hint: t("options.capabilityBundlesHint", lang),
      },
      {
        label: t("options.capabilityShare", lang),
        value: flag(caps.shareEnabled),
        hint: t("options.capabilityShareHint", lang),
      },
      {
        label: t("options.capabilitySnapshot", lang),
        value: flag(caps.snapshotsEnabled),
        hint: t("options.capabilitySnapshotHint", lang),
      },
      {
        label: t("options.rulesVersion", lang),
        value: String(caps.rulesVersion),
        hint: t("options.rulesVersionHint", lang),
      },
      {
        label: t("options.kernelVersion", lang),
        value: TAG_KERNEL_VERSION,
        hint: t("options.kernelVersionHint", lang),
      },
    ];
  }

  /** 快捷键：浏览器管理，这里只读展示 + 跳转修改（样式对齐实例区：标题右侧放按钮） */
  private renderShortcutsSection() {
    const { lang } = this.model;
    const rows: Array<[string, string, string]> = [
      [t("options.shortcutAdd", lang), t("options.shortcutAddHint", lang), "_execute_action"],
      [
        t("options.shortcutSearch", lang),
        t("options.shortcutSearchHint", lang),
        "search-bookmarks",
      ],
      [t("options.shortcutSilent", lang), t("options.shortcutSilentHint", lang), "silent-bookmark"],
    ];

    return html`
      <div class="settings-card">
        ${rows.map(
          ([label, hint, command]) => html`
            <div class="settings-row">
              <div class="settings-copy">
                <div class="settings-label-row">
                  <span class="settings-label">${label}</span>
                  ${this.tip(hint)}
                </div>
              </div>
              <div class="settings-control">
                <kbd class="settings-shortcut-key">
                  ${
                    this.model.shortcuts.find((item) => item.command === command)?.keys ||
                    t("options.shortcutNone", lang)
                  }
                </kbd>
              </div>
            </div>
          `,
        )}
      </div>
    `;
  }

  private renderCapabilityModal() {
    const id = this.model.capabilityOf;
    if (!id) return nothing;
    const { lang, capabilities, config } = this.model;
    const caps = capabilities[id];
    const instance = config.instances.find((item) => item.id === id);

    return html`
      <div
        class="modal active"
        role="dialog"
        aria-modal="true"
        aria-label=${t("options.capabilities", lang)}
        @keydown=${(event: KeyboardEvent) => {
          if (event.key === "Escape") this.setModel({ capabilityOf: null });
        }}
      >
        <div class="modal-overlay" @click=${() => this.setModel({ capabilityOf: null })}></div>
        <div class="modal-container settings-modal">
          <div class="modal-header">
            <h2 class="h6">${t("options.capabilities", lang)} · ${instance?.name ?? ""}</h2>
          </div>
          <div class="modal-body">
            ${
              caps
                ? html`<table class="table capability-table">
                    <tbody>
                      ${this.capabilityRows(caps).map(
                        (row) => html`
                          <tr>
                            <td>
                              <span class="settings-label-row">
                                <span>${row.label}</span>
                                ${this.tip(row.hint)}
                              </span>
                            </td>
                            <td>${row.value}</td>
                          </tr>
                        `,
                      )}
                    </tbody>
                  </table>`
                : html`<div class="form-input-hint">${t("options.capabilityEmpty", lang)}</div>`
            }
          </div>
          <div class="modal-footer">
            <button type="button" class="btn" @click=${() => this.setModel({ capabilityOf: null })}>
              ${t("common.close", lang)}
            </button>
          </div>
        </div>
      </div>
    `;
  }

  private renderAboutSection() {
    const { lang } = this.model;
    const version =
      (browser().runtime.getManifest?.() as { version?: string } | undefined)?.version ?? "-";
    const repo = "https://github.com/WooHooDai/linkding-cn-extension";

    return html`
      <div class="settings-card about-card">
        <div class="about-row">
          <div class="about-label">${t("options.aboutVersion", lang)}</div>
          <div class="about-value">${version}</div>
        </div>

        <div class="about-row">
          <div class="about-label">${t("options.aboutLink", lang)}</div>
          <div class="about-value about-links">
            <a href=${repo} target="_blank" rel="noreferrer">${t("options.aboutGithub", lang)}</a>
          </div>
        </div>

        <div class="about-row">
          <div class="about-label">${t("options.aboutBasedOn", lang)}</div>
          <div class="about-value">
            <a href="https://github.com/sissbruecker/linkding" target="_blank" rel="noreferrer">
              sissbruecker's linkding
            </a>
          </div>
        </div>
      </div>
    `;
  }

  private renderDirectory() {
    const lang = this.model.lang;
    const items: Array<[string, string]> = [
      ["appearance", t("options.navAppearance", lang)],
      ["metadata", t("options.navMetadata", lang)],
      ["saving", t("options.navSaving", lang)],
      ["instances", t("options.navInstances", lang)],
      ["shortcuts", t("options.navShortcuts", lang)],
      ["about", t("options.navAbout", lang)],
    ];

    return html`
      <nav class="settings-directory" aria-label=${t("options.title", lang)}>
        ${items.map(
          ([id, label]) => html`
            <button
              type="button"
              class="settings-directory-link ${this.model.activeSection === id ? "is-active" : ""}"
              data-section=${id}
              aria-current=${this.model.activeSection === id ? "location" : nothing}
              @click=${() => this.jumpTo(id)}
            >
              ${label}
            </button>
          `,
        )}
      </nav>
    `;
  }

  render() {
    const { lang, savedAt } = this.model;

    return html`
      <header class="settings-page-header">
        <div class="settings-title-row">
          <h1>${t("options.title", lang)}</h1>
          ${savedAt ? html`<span class="settings-saved">${t("options.saved", lang)}</span>` : nothing}
        </div>
      </header>

      <div class="settings-layout">
        <div class="settings-content">
          <section id="section-appearance" class="settings-section">
            <h2>${t("options.sectionAppearance", lang)}</h2>
            ${this.renderAppearanceSection()}
          </section>

          <section id="section-metadata" class="settings-section">
            <h2>${t("options.sectionMetadata", lang)}</h2>
            ${this.renderMetadataSection()}
          </section>

          <section id="section-saving" class="settings-section">
            <h2>${t("options.sectionSaving", lang)}</h2>
            ${this.renderSavingSection()}
          </section>

          <section id="section-instances" class="settings-section">
            <div class="settings-section-head">
              <h2>${t("options.sectionInstances", lang)}</h2>
              <button type="button" class="btn btn-primary" @click=${() => this.addInstance()}>
                ${t("options.add", lang)}
              </button>
            </div>
            ${this.renderInstanceSection()}
          </section>

          <section id="section-shortcuts" class="settings-section">
            <div class="settings-section-head">
              <h2>${t("options.sectionShortcuts", lang)}</h2>
              <button type="button" class="btn" @click=${() => this.openShortcutSettings()}>
                ${t("options.shortcutsOpen", lang)}
              </button>
            </div>
            ${this.renderShortcutsSection()}
          </section>

          <section id="section-about" class="settings-section">
            <h2>${t("options.sectionAbout", lang)}</h2>
            ${this.renderAboutSection()}
          </section>
        </div>

        ${this.renderDirectory()}
      </div>

      ${this.renderCapabilityModal()}
    `;
  }
}

customElements.define("ldcn-options", OptionsPage);
