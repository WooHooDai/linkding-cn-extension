// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { capturePage, captureWithSingleFile } from "../src/core/platform.js";

/** 让注入脚本在 jsdom 的 document 上直接跑，模拟页面上下文 */
function installChrome() {
  vi.stubGlobal("chrome", {
    scripting: {
      executeScript: async ({ func }: { func: () => unknown }) => [{ result: func() }],
    },
    runtime: {
      getURL: (path: string) => path,
      sendMessage: vi.fn(async () => {
        throw new Error("SingleFile is not installed");
      }),
    },
    tabs: { query: async () => [], create: vi.fn() },
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
  });
}

function setPage(head: string, title = "文档标题") {
  document.head.innerHTML = head;
  document.title = title;
  document.body.innerHTML = "";
}

beforeEach(() => {
  installChrome();
});

describe("capturePage：按服务端内置规则取页面元数据", () => {
  it("JSON-LD 优先：headline / author.name / image 都能取到", async () => {
    setPage(`
      <script type="application/ld+json">
        {
          "@type": "Article",
          "headline": "JSON-LD 标题",
          "description": "JSON-LD 描述",
          "author": { "@type": "Person", "name": "张三" },
          "image": { "url": "/cover.png" }
        }
      </script>
    `);

    const meta = await capturePage(1);
    expect(meta.title).toBe("JSON-LD 标题");
    expect(meta.description).toBe("JSON-LD 描述");
    expect(meta.author).toBe("张三");
    expect(meta.image).toBe("http://localhost:3000/cover.png");
  });

  it("跳过 WebSite / Organization 节点，取后面的内容节点", async () => {
    setPage(`
      <script type="application/ld+json">
        {
          "@graph": [
            { "@type": "WebSite", "name": "站点名" },
            { "@type": "Organization", "name": "组织名" },
            { "@type": "NewsArticle", "headline": "正文标题", "author": [{"name": "李四"}] }
          ]
        }
      </script>
    `);

    const meta = await capturePage(1);
    expect(meta.title).toBe("正文标题");
    expect(meta.author).toBe("李四");
  });

  it("没有 JSON-LD 时回落到 og / meta / <title>", async () => {
    setPage(
      `
        <meta property="og:title" content="OG 标题" />
        <meta name="description" content="meta 描述" />
        <meta name="author" content="王五" />
        <meta property="og:image" content="https://cdn.example.com/a.jpg" />
      `,
      "文档标题",
    );

    const meta = await capturePage(1);
    expect(meta.title).toBe("OG 标题");
    expect(meta.description).toBe("meta 描述");
    expect(meta.author).toBe("王五");
    expect(meta.image).toBe("https://cdn.example.com/a.jpg");
  });

  it("两者都没有时退回 <title>", async () => {
    setPage("", "只有标题");
    const meta = await capturePage(1);
    expect(meta.title).toBe("只有标题");
    expect(meta.author).toBe("");
  });

  it("坏 JSON 不会让整页失效", async () => {
    setPage(`
      <script type="application/ld+json">{ not json </script>
      <meta name="author" content="赵六" />
    `);
    const meta = await capturePage(1);
    expect(meta.author).toBe("赵六");
  });
});

describe("captureWithSingleFile：按浏览器选择 SingleFile 商店 ID", () => {
  it("Edge 优先使用 Edge 商店 ID", async () => {
    const ua = vi
      .spyOn(navigator, "userAgent", "get")
      .mockReturnValue(
        "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/142 Safari/537.36 Edg/142.0",
      );
    const calls: string[] = [];
    (chrome.runtime as any).sendMessage = vi.fn(async (id: string) => {
      calls.push(id);
      if (id === "efnbkdcfmcmnhlkaijjjmhjjgladedno") {
        return { content: "<html>edge</html>", filename: "edge.html" };
      }
      throw new Error("not installed");
    });

    const capture = await captureWithSingleFile(7);
    expect(calls).toEqual(["efnbkdcfmcmnhlkaijjjmhjjgladedno"]);
    expect(capture?.filename).toBe("edge.html");
    ua.mockRestore();
  });

  it("Edge 商店 ID 未安装时回退 Chrome 商店 ID", async () => {
    const ua = vi
      .spyOn(navigator, "userAgent", "get")
      .mockReturnValue(
        "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/142 Safari/537.36 Edg/142.0",
      );
    const calls: string[] = [];
    (chrome.runtime as any).sendMessage = vi.fn(async (id: string) => {
      calls.push(id);
      if (id === "mpiodijhokgodhhofbcjdecpffjipkle") {
        return { content: "<html>chrome</html>" };
      }
      throw new Error("not installed");
    });

    const capture = await captureWithSingleFile(7);
    expect(calls).toEqual(["efnbkdcfmcmnhlkaijjjmhjjgladedno", "mpiodijhokgodhhofbcjdecpffjipkle"]);
    expect(capture?.filename).toBe("snapshot.html");
    ua.mockRestore();
  });
});
