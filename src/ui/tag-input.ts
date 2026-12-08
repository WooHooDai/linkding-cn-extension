import { LitElement, html, nothing } from "lit";
import { getCurrentWord, getCurrentWordBounds, suggestTags } from "../core/kernel.js";
import type { Tag, TagRules } from "../core/types.js";
import type { Lang } from "../i18n/index.js";

/**
 * 标签输入框 + 候选下拉。
 *
 * 规则全部来自内核（打分/排序/上限/取词边界），这里只负责：
 *   - 输入法合成（IME）期间不抢键，避免中文输入时回车被吞
 *   - ↑↓/回车/Tab/点击的补全交互
 * 候选上限用 rules.max_suggestions_compact（弹窗比网页窄）。
 */
export class TagInput extends LitElement {
  static properties = {
    value: { type: String },
    inputId: { type: String },
    tags: { type: Array },
    rules: { type: Object },
    placeholder: { type: String },
    lang: { type: String },
    autoFocus: { type: Boolean, attribute: "autofocus" },
    suggestions: { state: true },
    selectedIndex: { state: true },
    composing: { state: true },
    open: { state: true },
  };

  // 必须用 declare：target=ES2022 时 useDefineForClassFields 会生成真实字段，
  // 把 ReactiveElement 生成的访问器整个覆盖掉（lit 会直接报 class-field-shadowing）
  declare value: string;
  declare inputId: string | undefined;
  declare tags: Tag[];
  declare rules: TagRules | undefined;
  declare placeholder: string;
  declare lang: Lang;
  declare autoFocus: boolean;
  declare suggestions: Tag[];
  declare selectedIndex: number;
  declare composing: boolean;
  declare open: boolean;

  private input!: HTMLInputElement;

  /**
   * 候选面板挂 fixed：弹窗的滚动容器会裁掉 absolute 子元素，
   * 用 fixed + 每次打开时算一次坐标，面板永远贴在输入框下方。
   */
  private closeOnScroll = (event: Event) => {
    // 候选列表自己滚动（鼠标中键/滚轮）不该被当成「页面滚了」而关掉
    const target = event.target as Node | null;
    if (target && this.contains(target)) return;
    this.open = false;
  };

  constructor() {
    super();
    this.value = "";
    this.inputId = undefined;
    this.tags = [];
    this.rules = undefined;
    this.placeholder = "";
    this.lang = "zh";
    this.autoFocus = false;
    this.suggestions = [];
    this.selectedIndex = 0;
    this.composing = false;
    this.open = false;
  }

  createRenderRoot() {
    return this;
  }

  firstUpdated() {
    this.input = this.querySelector("input") as HTMLInputElement;
    this.input.value = this.value;
    if (this.autoFocus) {
      // 组件自己的首帧渲染完成后才拿得到 input，父组件那边等不到这一刻
      this.input.focus();
      const end = this.input.value.length;
      this.input.setSelectionRange(end, end);
    }
  }

  updated(changed: Map<string, unknown>) {
    if (changed.has("value") && this.input && this.input.value !== this.value) {
      this.input.value = this.value;
    }
    if (changed.has("open")) {
      this.syncMenuLayout();
    }
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("scroll", this.closeOnScroll, true);
  }

  private syncMenuLayout() {
    const menu = this.querySelector<HTMLElement>(".menu");
    if (!menu) return;

    if (!this.open) {
      window.removeEventListener("scroll", this.closeOnScroll, true);
      menu.removeAttribute("style");
      return;
    }

    window.addEventListener("scroll", this.closeOnScroll, true);
    requestAnimationFrame(() => this.positionMenu(menu));
  }

  private positionMenu(menu: HTMLElement) {
    const anchor = this.querySelector<HTMLElement>(".form-autocomplete-input");
    if (!anchor || !this.open) return;

    const rect = anchor.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom;
    const openUp = below < 160 && rect.top > below;
    const available = openUp ? rect.top : below;

    menu.style.position = "fixed";
    menu.style.left = `${rect.left}px`;
    menu.style.width = `${rect.width}px`;
    menu.style.maxHeight = `${Math.min(220, Math.max(96, available - 12))}px`;
    menu.style.zIndex = "60";
    menu.style.bottom = openUp ? `${window.innerHeight - rect.top + 2}px` : "auto";
    menu.style.top = openUp ? "auto" : `${rect.bottom + 2}px`;
  }

  private emitValue(value: string) {
    this.value = value;
    this.dispatchEvent(
      new CustomEvent("tag-change", { detail: { value }, bubbles: true, composed: true }),
    );
  }

  private refreshSuggestions() {
    const word = getCurrentWord(this.input);
    const rules = {
      ...(this.rules ?? ({} as TagRules)),
      max_suggestions: this.rules?.max_suggestions_compact ?? 10,
    } as TagRules;

    const candidates = word ? suggestTags(this.tags, word, rules) : [];
    // 唯一候选与输入完全相同就不弹：补不出新东西，只是挡住下面的字段
    const nothingToComplete = candidates.length === 1 && candidates[0].name === word;

    this.suggestions = candidates;
    this.selectedIndex = 0;
    this.open = Boolean(word && candidates.length && !nothingToComplete);
  }

  private handleInput(event: Event) {
    const target = event.target as HTMLInputElement;
    this.emitValue(target.value);
    this.refreshSuggestions();
  }

  private handleCompositionStart() {
    this.composing = true;
  }

  private handleCompositionEnd(event: CompositionEvent) {
    this.composing = false;
    this.emitValue((event.target as HTMLInputElement).value);
    this.refreshSuggestions();
  }

  private handleKeyDown(event: KeyboardEvent) {
    // 输入法合成中：回车/上下键属于输入法，不能抢
    if (event.isComposing || this.composing) return;

    if (this.open && (event.key === "Enter" || event.key === "Tab")) {
      const suggestion = this.suggestions[this.selectedIndex];
      if (suggestion) {
        this.complete(suggestion.name);
        event.preventDefault();
        return;
      }
    }
    if (event.key === "Escape") {
      this.open = false;
      event.preventDefault();
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      this.selectedIndex = (this.selectedIndex + 1) % Math.max(this.suggestions.length, 1);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      this.selectedIndex =
        (this.selectedIndex - 1 + this.suggestions.length) % Math.max(this.suggestions.length, 1);
    }
  }

  private complete(name: string) {
    const bounds = getCurrentWordBounds(this.input);
    const text = this.input.value;
    const head = text.slice(0, bounds.start);
    // 光标后面通常已经有一个空格/逗号，补全时吃掉它，避免出现两个分隔符
    const tail = text.slice(bounds.end).replace(/^[ \t,，]+/, "");
    const next = tail ? `${head}${name} ${tail}` : `${head}${name} `;
    this.input.value = next;
    this.input.setSelectionRange(head.length + name.length + 1, head.length + name.length + 1);
    this.emitValue(next);
    this.open = false;
    this.suggestions = [];
    this.input.focus();
  }

  private handleBlur() {
    // 点击候选项时先 mousedown preventDefault，这里延迟一点避免闪退
    window.setTimeout(() => {
      if (!this.matches(":focus-within")) this.open = false;
    }, 120);
  }

  render() {
    // 候选条目只显示标签名，没有计数和提示行，样式走主题里的 .menu / .menu-item
    return html`
      <div class="form-autocomplete">
        <div
          class="form-autocomplete-input form-input ${this.open ? "is-focused" : ""}"
          @keydown=${(event: KeyboardEvent) => this.handleKeyDown(event)}
        >
          <input
            id=${this.inputId ?? nothing}
            class="form-input"
            type="text"
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            .value=${this.value}
            placeholder=${this.placeholder}
            @input=${(event: Event) => this.handleInput(event)}
            @compositionstart=${() => this.handleCompositionStart()}
            @compositionend=${(event: CompositionEvent) => this.handleCompositionEnd(event)}
            @focus=${() => this.refreshSuggestions()}
            @blur=${() => this.handleBlur()}
          />
        </div>
        <ul class="menu ${this.open ? "open" : ""}">
          ${this.suggestions.map(
            (tag, index) => html`
              <li class="menu-item ${index === this.selectedIndex ? "selected" : ""}">
                <a
                  href="#"
                  @pointerdown=${(event: Event) => {
                    event.preventDefault();
                    this.complete(tag.name);
                  }}
                  @click=${(event: Event) => event.preventDefault()}
                >
                  ${tag.name}
                </a>
              </li>
            `,
          )}
        </ul>
      </div>
    `;
  }
}

customElements.define("ldcn-tag-input", TagInput);
