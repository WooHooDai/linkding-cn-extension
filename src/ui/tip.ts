import { LitElement, html } from "lit";

/**
 * 说明气泡：设置页里所有「解释性文字」都收进 info 图标，悬停显示、点击切换，
 * 点击外部关闭。图标为 1024 视口的实心 info 图标，与实例设置页字形一致。
 */
/** 所有已挂载的 tip：共用一份 document 监听，避免每个 tip 各挂一个 */
const instances = new Set<InfoTip>();
let listening = false;

function closeAll(except?: InfoTip) {
  for (const tip of instances) {
    if (tip !== except && tip.open) tip.close();
  }
}

function ensureListener() {
  if (listening) return;
  listening = true;
  document.addEventListener(
    "pointerdown",
    (event) => {
      const target = event.target as Node | null;
      for (const tip of instances) {
        if (target && tip.contains(target)) continue;
        if (tip.open) tip.close();
      }
    },
    true,
  );
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeAll();
  });
}

export class InfoTip extends LitElement {
  static properties = {
    text: { type: String },
    open: { state: true },
  };

  declare text: string;
  declare open: boolean;

  constructor() {
    super();
    this.text = "";
    this.open = false;
  }

  createRenderRoot() {
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    instances.add(this);
    ensureListener();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    instances.delete(this);
  }

  /** 供共用监听器关闭自己 */
  close() {
    if (this.open) this.open = false;
  }

  render() {
    return html`
      <span class="info-tip ${this.open ? "is-open" : ""}">
        <button
          type="button"
          class="info-tip-btn"
          aria-label=${this.text}
          aria-expanded=${this.open ? "true" : "false"}
          @click=${(event: Event) => {
            event.preventDefault();
            event.stopPropagation();
            const next = !this.open;
            closeAll(this);
            this.open = next;
          }}
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            width="14"
            height="14"
            viewBox="0 0 1024 1024"
            fill="currentColor"
            aria-hidden="true"
          >
            <path
              d="M580.27008 273.07008c0 37.66272-30.5664 68.27008-68.27008 68.27008s-68.27008-30.59712-68.27008-68.27008a68.27008 68.27008 0 0 1 136.54016 0zM546.12992 750.94016v-307.2A34.10944 34.10944 0 0 0 512 409.6H375.47008v68.27008h102.4v273.07008h-102.4V819.2h273.05984v-68.25984h-102.4z"
            ></path>
          </svg>
        </button>
        <span class="info-tip-body" role="tooltip">${this.text}</span>
      </span>
    `;
  }
}

customElements.define("ldcn-tip", InfoTip);
