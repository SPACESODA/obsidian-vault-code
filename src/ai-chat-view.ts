import {
	ItemView,
	WorkspaceLeaf,
	setIcon,
	getIcon,
	Notice,
	TFile,
	ToggleComponent,
	debounce,
	SuggestModal,
	App,
	Platform,
	type Menu,
} from "obsidian";
import type VaultCodePlugin from "./main";
import { t } from "./i18n";
import type { AgyModelInfo, AIProcessHandle, AIProvider, ReasoningEffort } from "./ai-service";
import {
	DEFAULT_AGY_MODELS,
	ALL_AGENT_DEFS,
	getAgentDisplayName,
	resolveOptimalModel,
	supportsReasoningEffort,
} from "./ai-service";
import { AIChatHistoryModal } from "./ai-history-modal";
import { createCustomMenu } from "./custom-menu";
import { isConnectionProvider, connectionProvider, extractEditProposal } from "./ai-connections";
import { AIEditReviewModal } from "./ai-edit-review";
import { CHAT_TITLE_LIMIT } from "./ai-chat-title";
import { chatErrorContent, isChatPermissionError } from "./ai-chat-feedback";
import { renderChatMarkdown, disposeChatMarkdown } from "./ai-chat-markdown";
import { type SelectionQuote, selectionLabel, quoteMessage, captureSelection, webPageMessage } from "./ai-selection";
import type { ChatMetadata } from "./ai-storage";
import { snapshotPage, type WebPageContext, type WebPageTarget } from "./ai-web-context";

export const VIEW_TYPE_AI_CHAT = "vault-code-ai-chat";

export interface ChatMessage {
	id: string;
	role: "user" | "assistant";
	content: string;
	timestamp: number;
}

export class ModelSuggestModal extends SuggestModal<AgyModelInfo> {
	private models: AgyModelInfo[];
	private selectedModelId: string;
	private onSelect: (model: AgyModelInfo) => void;
	private statusEl?: HTMLElement;
	private refreshEl?: HTMLButtonElement;

	constructor(
		app: App,
		models: AgyModelInfo[],
		selectedModelId: string,
		onSelect: (model: AgyModelInfo) => void,
		private options?: { allowCustom: boolean; onRefresh: () => void },
	) {
		super(app);
		this.models = models;
		this.selectedModelId = selectedModelId;
		this.onSelect = onSelect;
		this.setPlaceholder(t("aiChatSearchModelPlaceholder"));
		this.modalEl.addClass("vault-code-model-picker");
		if (options) {
			const controls = this.modalEl.createDiv({ cls: "vault-code-model-suggest-controls" });
			this.modalEl.insertBefore(controls, this.resultContainerEl);
			this.statusEl = controls.createSpan();
			this.refreshEl = this.modalEl.createEl("button", { cls: "clickable-icon vault-code-model-suggest-refresh" });
			setIcon(this.refreshEl, "refresh-cw");
			this.refreshEl.createSpan({ cls: "vault-code-model-refresh-label", text: t("aiChatRefreshModels") });
			controls.hide();
			this.refreshEl.addEventListener("click", options.onRefresh);
		}
	}

	setModels(models: AgyModelInfo[], loading: boolean): void {
		this.models = models;
		this.statusEl?.setText(loading ? t("aiChatLoadingModels") : "");
		if (loading) this.statusEl?.parentElement?.show();
		else this.statusEl?.parentElement?.hide();
		if (this.refreshEl) this.refreshEl.disabled = loading;
		this.inputEl.dispatchEvent(new Event("input", { bubbles: true }));
	}

	getSuggestions(query: string): AgyModelInfo[] {
		const q = query.toLowerCase().trim();
		if (!q) return this.models;
		const matches = this.models.filter(
			(m) =>
				m.displayName.toLowerCase().includes(q) ||
				m.id.toLowerCase().includes(q),
		);
		const id = query.trim();
		return matches.length || !this.options?.allowCustom || !/^[\w./:@+-]+$/.test(id)
			? matches : [{ id, displayName: id }];
	}

	renderSuggestion(model: AgyModelInfo, el: HTMLElement): void {
		el.empty();
		el.addClass("vault-code-model-suggest-item");

		const isSelected = model.id === this.selectedModelId;
		if (isSelected) {
			el.addClass("is-selected");
		}

		const textWrapper = el.createDiv({ cls: "vault-code-model-suggest-text" });
		const titleEl = textWrapper.createDiv({
			cls: "vault-code-model-suggest-title",
			text: model.id === "default" ? t("aiChatAgentDefault") : model.displayName,
		});
		titleEl.setAttribute("title", model.id === "default" ? t("aiChatAgentDefaultDescription") : model.displayName);

		if (model.id !== model.displayName) {
			textWrapper.createDiv({
				cls: "vault-code-model-suggest-id",
				text: model.id,
			});
		}

		if (isSelected) {
			const checkSpan = el.createSpan({ cls: "vault-code-model-suggest-check" });
			setIcon(checkSpan, "check");
		}
	}

	onChooseSuggestion(model: AgyModelInfo): void {
		this.onSelect(model);
	}
}

export class AIChatView extends ItemView {
	public plugin: VaultCodePlugin;
	private messages: ChatMessage[] = [];
	private conversationId?: string;
	private selectedProvider: AIProvider;
	private selectedModel: string;
	private selectedReasoningEffort: ReasoningEffort = "auto";
	private chatScope: "active-note" | "vault";
	private mode: "safe" | "edit";
	private isGenerating = false;
	private followOutput = true;
	private messageResizeObserver: ResizeObserver | null = null;
	private submissionId = 0;
	private chatLoadId = 0;
	private chatSaveTask: Promise<void> = Promise.resolve();
	private pendingChatFiles = new WeakMap<ChatMessage[], Promise<TFile>>();
	private safeRequest: { userId: string; text: string; file: TFile | null; quote: SelectionQuote | null; scope: "active-note" | "vault"; page?: WebPageContext } | null = null;
	private activeProcessHandle: AIProcessHandle | null = null;
	private availableModels: AgyModelInfo[] = [];
	private modelLoadId = 0;
	private loadingProvider: AIProvider | null = null;
	private modelLoadTask: Promise<void> | null = null;
	private modelPicker?: { provider: AIProvider; modal: ModelSuggestModal };
	private activeMenu?: Menu;

	// Active chat file in vault
	private currentChatFile: TFile | null = null;
	private currentChatTitle = t("aiChatNewChat");
	private autoTitlePending = true;
	private titleRequest?: AbortController;
	private aiTitleButton?: HTMLButtonElement;

	// Context pinning state
	private pinnedContextFile: TFile | null = null;
	private pinnedWebPage: WebPageTarget | null = null;
	private isContextPinned = false;
	private contextExcluded = false;
	private lastRenderedContextKey = "";

	// UI Elements
	private titleWrapperEl!: HTMLElement;
	private headerTitleEl!: HTMLElement;
	private isEditingTitle = false;
	private messagesContainerEl!: HTMLElement;
	private inputEl!: HTMLTextAreaElement;
	private sendBtnEl!: HTMLElement;
	private providerBtnEl!: HTMLElement;
	private modelBtnEl!: HTMLElement;
	private effortBtnEl!: HTMLElement;
	private modeBtnEl!: HTMLElement;
	private continueBtnEl?: HTMLButtonElement;
	private permissionAction: { button: HTMLButtonElement; userId: string } | null = null;
	private vaultToggle: ToggleComponent | null = null;
	private vaultToggleWrapper!: HTMLElement;
	private contextChipEl!: HTMLElement;
	private quoteContainerEl!: HTMLElement;
	private pendingQuote: SelectionQuote | null = null;
	private contextPinBtnEl!: HTMLElement;
	private openNoteBtnEl!: HTMLElement;

	// Streaming render queue
	private currentStreamingMsgEl: HTMLElement | null = null;
	private currentTypingIndicatorEl: HTMLElement | null = null;
	private renderRafId: number | null = null;

	constructor(leaf: WorkspaceLeaf, plugin: VaultCodePlugin) {
		super(leaf);
		this.plugin = plugin;
		this.selectedProvider = plugin.settings.aiProvider || "antigravity";
		const remembered = plugin.settings.aiProviderLastModel?.[this.selectedProvider];
		this.selectedModel =
			remembered && remembered !== "auto"
				? remembered
				: resolveOptimalModel(this.selectedProvider);
		this.selectedReasoningEffort = plugin.settings.aiReasoningEffort || "auto";
		this.chatScope = plugin.settings.aiScope || "active-note";
		this.mode = plugin.settings.aiMode || "safe";
	}

	private isEnabled(): boolean { return Platform.isDesktop && this.plugin.settings.enableAIChat !== false; }

	public deactivate(): void {
		this.chatLoadId++;
		this.cancelTitleRequest();
		this.modelLoadId++;
		this.modelPicker?.modal.close();
		this.modelPicker = undefined;
		this.activeMenu?.hide();
		this.activeMenu = undefined;
		this.loadingProvider = null;
		this.modelLoadTask = null;
		this.stopGenerating();
	}

	getViewType(): string {
		return VIEW_TYPE_AI_CHAT;
	}

	getDisplayText(): string {
		return t("askAI");
	}

	getIcon(): string {
		return "sparkles";
	}

	async onOpen(): Promise<void> {
		if (!this.isEnabled()) { this.leaf.detach(); return; }
		const container = this.contentEl;
		container.empty();
		container.addClass("vault-code-ai-chat-view");

		this.buildHeader(container);
		this.buildMessageList(container);
		this.buildFooter(container);

		// Fetch available models asynchronously for active provider
		void this.loadModelsForProvider(this.selectedProvider);

		// Listen to active note changes to update context chip
		this.registerEvent(
			this.app.workspace.on("active-leaf-change", (leaf) => {
				if (leaf === this.leaf || leaf?.view === this) return;
				this.updateContextChip();
			}),
		);
		this.registerEvent(
			this.app.workspace.on("file-open", () => {
				this.updateContextChip();
			}),
		);

		this.updateContextChip();
	}

	private modelsForPicker(): AgyModelInfo[] {
		const models = this.availableModels.filter(model => model.id !== "auto");
		// A saved explicit model remains selectable even if discovery is unavailable.
		if (!isConnectionProvider(this.selectedProvider) && this.selectedModel && this.selectedModel !== "auto" && !models.some(model => model.id === this.selectedModel)) {
			return [...models, { id: this.selectedModel, displayName: this.selectedModel }];
		}
		return models;
	}

	private loadModelsForProvider(provider: AIProvider, force = false): Promise<void> {
		if (!this.isEnabled()) return Promise.resolve();
		if (this.loadingProvider === provider && this.modelLoadTask) return this.modelLoadTask;
		const requestId = ++this.modelLoadId;
		this.availableModels = this.plugin.aiService.getCachedModels?.(provider)
			?? ALL_AGENT_DEFS.find(def => def.id === provider)?.models ?? [];
		this.loadingProvider = provider;
		this.updateModelBtnLabel();
		const task = (async () => {
			try {
				const models = await this.plugin.aiService.getModelsForProvider(provider, force);
				if (!this.isEnabled() || provider !== this.selectedProvider || requestId !== this.modelLoadId) return;
				this.availableModels = models.filter((m) => m.id !== "auto");
				if (!this.isGenerating && this.availableModels.length > 0
					&& !this.availableModels.some((m) => m.id === this.selectedModel)
					&& (isConnectionProvider(provider) || !this.selectedModel || this.selectedModel === "auto" || this.selectedModel === "default")) {
					this.selectedModel = this.availableModels.find((m) => m.id === "default")?.id
						|| this.availableModels[0]?.id || resolveOptimalModel(provider);
					if (!this.plugin.settings.aiProviderLastModel) this.plugin.settings.aiProviderLastModel = {};
					this.plugin.settings.aiProviderLastModel[provider] = this.selectedModel;
					void this.plugin.saveSettings();
					if (this.currentChatFile) {
						void this.plugin.aiStorage.updateChatModel(this.currentChatFile, this.selectedModel);
					}
				}

			} catch {
				// Keep the current choices; the picker can retry discovery.
			} finally {
				if (requestId === this.modelLoadId) {
					this.loadingProvider = null;
					this.modelLoadTask = null;
					this.updateModelBtnLabel();
					if (this.modelPicker?.provider === provider) this.modelPicker.modal.setModels(this.modelsForPicker(), false);
				}
			}
		})();
		this.modelLoadTask = task;
		return task;
	}

	override getState(): Record<string, unknown> {
		return {
			chatPath: this.currentChatFile?.path || null,
		};
	}

	override async setState(state: Record<string, unknown>, result: unknown): Promise<void> {
		if (!this.isEnabled()) return;
		const superSetState = (ItemView.prototype as unknown as { setState?: (s: unknown, r: unknown) => Promise<void> }).setState;
		if (superSetState) {
			await superSetState.call(this, state, result);
		}
		if (typeof state?.chatPath === "string" && state.chatPath) {
			const file = this.app.vault.getAbstractFileByPath(state.chatPath);
			if (file instanceof TFile) {
				await this.loadChatFromFile(file);
			}
		}
	}

	async onClose(): Promise<void> {
		this.deactivate();
		await this.chatSaveTask;
		this.disposeMessageRendering();
		if (this.renderRafId !== null) {
			window.cancelAnimationFrame(this.renderRafId);
			this.renderRafId = null;
		}
	}

	private buildHeader(container: HTMLElement): void {
		const headerEl = container.createDiv({ cls: "vault-code-chat-header" });

		this.titleWrapperEl = headerEl.createDiv({ cls: "vault-code-chat-header-title" });
		const iconEl = this.titleWrapperEl.createSpan({ cls: "vault-code-chat-header-icon" });
		setIcon(iconEl, "sparkles");
		this.headerTitleEl = this.titleWrapperEl.createSpan({
			cls: "vault-code-chat-header-title-text",
			text: t("askAI"),
		});
		this.headerTitleEl.addEventListener("click", () => {
			this.startEditingChatTitle();
		});

		const actionsEl = headerEl.createDiv({ cls: "vault-code-chat-header-actions" });

		this.aiTitleButton = actionsEl.createEl("button", {
			cls: "clickable-icon vault-code-chat-header-btn",
			attr: { type: "button", "aria-label": t("aiChatRenameWithAI") },
		});
		setIcon(this.aiTitleButton, getIcon("wand-sparkles") ? "wand-sparkles" : "sparkles");
		this.aiTitleButton.hide();
		this.aiTitleButton.onclick = () => {
			void this.generateChatTitle(this.messages.map(({ role, content }) => ({
				role, content: role === "assistant" ? extractEditProposal(content)?.explanation ?? content : content,
			})), this.selectedProvider, this.selectedModel, true);
		};

		// 1. Open as Note button (hidden until note is created)
		this.openNoteBtnEl = actionsEl.createEl("button", {
			cls: "clickable-icon vault-code-chat-header-btn",
			attr: { "aria-label": t("aiChatOpenAsNote") },
		});
		setIcon(this.openNoteBtnEl, "file-text");
		this.openNoteBtnEl.addEventListener("click", () => this.openActiveChatAsNote());
		this.openNoteBtnEl.hide();

		// 2. History button
		const historyBtn = actionsEl.createEl("button", {
			cls: "clickable-icon vault-code-chat-header-btn",
			attr: { "aria-label": t("aiChatHistoryTitle") },
		});
		setIcon(historyBtn, "history");
		historyBtn.addEventListener("click", () => this.openHistoryModal());

		// 3. New Chat button
		const newChatBtn = actionsEl.createEl("button", {
			cls: "clickable-icon vault-code-chat-header-btn",
			attr: { "aria-label": t("aiChatNewChat") },
		});
		setIcon(newChatBtn, "plus");
		newChatBtn.addEventListener("click", () => this.startNewChat());
	}

	private cancelTitleRequest(): void {
		this.titleRequest?.abort();
		this.titleRequest = undefined;
		if (this.aiTitleButton) this.aiTitleButton.disabled = false;
	}

	private async generateChatTitle(
		messages: readonly Pick<ChatMessage, "role" | "content">[],
		provider: AIProvider,
		model: string,
		manual = false,
	): Promise<void> {
		const file = this.currentChatFile;
		if (!file || !this.isEnabled() || this.isEditingTitle || this.titleRequest || !messages.some(message => message.content.trim())) return;
		if (!manual && !this.autoTitlePending) return;
		this.autoTitlePending = false;
		const expected = this.currentChatTitle;
		const defaultTitle = t("aiChatNewChat");
		const request = new AbortController();
		this.titleRequest = request;
		if (this.aiTitleButton) this.aiTitleButton.disabled = true;
		const current = () => !request.signal.aborted && this.isEnabled() &&
			this.currentChatFile === file && this.currentChatTitle === expected;
		try {
			const title = await this.plugin.aiService.generateChatTitle(messages, provider, model, request.signal);
			if (!current()) return;
			if (title === expected) return;
			const saved = title && await this.saveChatTitle(file, title,
				value => current() && (value === expected || (typeof value !== "string" && expected === defaultTitle)));
			if (!saved && manual && current()) new Notice(t("aiChatTitleFailed"));
		} catch {
			if (manual && current()) new Notice(t("aiChatTitleFailed"));
		} finally {
			if (this.titleRequest === request) this.cancelTitleRequest();
		}
	}

	private saveChatTitle(file: TFile, title: string, canApply?: (current: unknown) => boolean): Promise<boolean> {
		const saved = this.chatSaveTask.then(async () => {
			const updated = await this.plugin.aiStorage.updateChatTitle(file, title, canApply);
			if (updated && this.currentChatFile === file && this.isEnabled()) {
				this.currentChatTitle = title;
				this.headerTitleEl?.setText(title);
				if (this.headerTitleEl) this.headerTitleEl.title = `${title} (${t("aiChatRenameChat")})`;
			}
			return updated;
		});
		this.chatSaveTask = saved.then(() => undefined).catch(error => { console.error("Vault Code: Failed to update chat title", error); });
		return saved;
	}

	private startEditingChatTitle(): void {
		if (this.isEditingTitle || !this.currentChatFile) return;
		this.cancelTitleRequest();
		this.autoTitlePending = false;
		this.isEditingTitle = true;

		const file = this.currentChatFile;
		const currentTitle = this.currentChatTitle;
		this.headerTitleEl.hide();

		const input = this.titleWrapperEl.createEl("input", {
			type: "text",
			cls: "vault-code-chat-title-input",
			value: currentTitle.slice(0, CHAT_TITLE_LIMIT),
			attr: {
				maxlength: String(CHAT_TITLE_LIMIT),
				spellcheck: "false",
				autocomplete: "off",
			},
		});

		input.focus();
		input.select();

		let finished = false;
		const finish = async (save: boolean) => {
			if (finished) return;
			finished = true;
			this.isEditingTitle = false;

			const newTitle = input.value.trim().slice(0, CHAT_TITLE_LIMIT);
			input.remove();
			this.headerTitleEl.show();

			if (save && newTitle && newTitle !== currentTitle && this.currentChatFile === file) {
				try { await this.saveChatTitle(file, newTitle); }
				catch { new Notice(t("aiChatTitleFailed")); }
			}
		};

		input.addEventListener("keydown", (e: KeyboardEvent) => {
			if (e.isComposing) return;
			if (e.key === "Enter") {
				e.preventDefault();
				void finish(true);
			} else if (e.key === "Escape") {
				e.preventDefault();
				void finish(false);
			}
		});

		input.addEventListener("blur", () => {
			void finish(true);
		});
	}

	private buildMessageList(container: HTMLElement): void {
		// Markdown, images and diagrams can change height after the initial render.
		this.messageResizeObserver?.disconnect();
		this.messageResizeObserver = new ResizeObserver(() => this.scrollToBottom());
		this.messagesContainerEl = container.createDiv({
			cls: "vault-code-chat-messages",
		});
		this.messagesContainerEl.addEventListener("scroll", () => {
			const el = this.messagesContainerEl;
			this.followOutput = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
		}, { passive: true });
		this.messagesContainerEl.addEventListener("contextmenu", (e: MouseEvent) => {
			const target = e.target as HTMLElement | null;
			if (!target) return;
			const msgEl = target.closest<HTMLElement>(".vault-code-chat-msg");
			const selection = window.getSelection()?.toString()?.trim();
			if (!msgEl && !selection) return;

			e.preventDefault();
			const msgId = msgEl?.getAttribute("data-msg-id");
			const msg = msgId ? this.messages.find((m) => m.id === msgId) : null;

			const menu = createCustomMenu();
			if (selection) {
				menu.addItem((item) => {
					item.setTitle(t("aiChatCopy"))
						.setIcon("copy")
						.onClick(() => {
							void navigator.clipboard.writeText(selection).then(() => {
								new Notice(t("aiChatCopied"));
							});
						});
				});
			}
			if (msg) {
				menu.addItem((item) => {
					item.setTitle(t("aiChatCopy"))
						.setIcon("copy")
						.onClick(() => {
							void navigator.clipboard.writeText(msg.content).then(() => {
								new Notice(t("aiChatCopied"));
							});
						});
				});
			}
			this.showChatMenu(menu, e);
		});
		this.renderMessages();
	}

	private buildFooter(container: HTMLElement): void {
		const footerEl = container.createDiv({ cls: "vault-code-chat-footer" });
		const inputCard = footerEl.createDiv({ cls: "vault-code-chat-input-card" });

		// Context chip inside the card (top)
		this.contextChipEl = inputCard.createDiv({ cls: "vault-code-chat-context-chip" });

		this.quoteContainerEl = inputCard.createDiv({ cls: "vault-code-chat-quote-container" });
		this.renderSelectionQuote();

		// Message entry field row (middle) with send button at top-right corner
		const inputRow = inputCard.createDiv({ cls: "vault-code-chat-input-row" });

		this.inputEl = inputRow.createEl("textarea", {
			cls: "vault-code-chat-input",
			attr: {
				placeholder: t("aiChatPlaceholder"),
				rows: "1",
			},
		});

		this.inputEl.addEventListener("keydown", (e: KeyboardEvent) => {
			if (e.isComposing) return;
			if (e.key === "Enter" && !e.shiftKey) {
				e.preventDefault();
				void this.handleSubmit();
			}
		});

		this.inputEl.addEventListener(
			"input",
			debounce(() => {
				this.autoResizeTextarea();
				this.updateSendButtonState();
			}, 50, true),
		);

		// Send / Stop button inside top-right corner of message entry field
		this.sendBtnEl = inputRow.createEl("button", {
			cls: "vault-code-chat-send-btn",
			attr: { "aria-label": t("aiChatSend") },
		});
		setIcon(this.sendBtnEl, "send");
		this.sendBtnEl.addEventListener("click", () => {
			if (this.isGenerating) {
				this.stopGenerating();
			} else {
				void this.handleSubmit();
			}
		});

		// Bottom controls inside the card
		const cardBottom = inputCard.createDiv({ cls: "vault-code-chat-card-bottom" });

		// Row 1: Provider selection & Model selection
		const topRow = cardBottom.createDiv({ cls: "vault-code-chat-bottom-row-top" });
		this.providerBtnEl = topRow.createEl("button", {
			cls: "vault-code-chat-pill vault-code-chat-pill-provider",
			attr: { "aria-label": t("aiChatProviderSelect") },
		});
		this.providerBtnEl.addEventListener("click", (e) => {
			void this.showProviderMenu(e);
		});

		this.modelBtnEl = topRow.createEl("button", {
			cls: "vault-code-chat-pill vault-code-chat-pill-model",
			attr: { "aria-label": t("settingsAIDefaultModelName") },
		});
		this.modelBtnEl.addEventListener("click", (e) => this.showModelMenu(e));

		this.effortBtnEl = topRow.createEl("button", {
			cls: "vault-code-chat-pill vault-code-chat-pill-effort",
			attr: { "aria-label": t("aiChatReasoningEffort") },
		});
		this.effortBtnEl.addEventListener("click", (e) => this.showEffortMenu(e));

		// Row 2: Mode pill and Entire Vault toggle
		const bottomRow = cardBottom.createDiv({ cls: "vault-code-chat-bottom-row-bottom" });
		this.modeBtnEl = bottomRow.createEl("button", {
			cls: "vault-code-chat-pill vault-code-chat-pill-mode",
			attr: { "aria-label": t("settingsAIDefaultModeName") },
		});
		this.modeBtnEl.addEventListener("click", (e) => this.showModeMenu(e));
		this.continueBtnEl = bottomRow.createEl("button", {
			cls: "vault-code-chat-pill",
			text: t("aiChatContinue"),
			attr: { type: "button", hidden: "" },
		});
		this.continueBtnEl.addEventListener("click", () => this.prepareContinuation());

		// Entire Vault toggle (default off)
		this.vaultToggleWrapper = bottomRow.createDiv({ cls: "vault-code-chat-toggle-vault" });
		const toggleLabel = this.vaultToggleWrapper.createSpan({
			cls: "vault-code-toggle-label",
			text: t("aiChatScopeVault"),
		});
		const toggle = new ToggleComponent(this.vaultToggleWrapper)
			.setValue(this.chatScope === "vault")
			.onChange((checked) => {
				this.contextExcluded = false;
				this.setChatScope(checked ? "vault" : "active-note");
			});
		this.vaultToggle = toggle;
		toggleLabel.addEventListener("click", () => {
			const newVal = !toggle.getValue();
			toggle.setValue(newVal);
			this.contextExcluded = false;
			this.setChatScope(newVal ? "vault" : "active-note");
		});

		this.updateProviderBtnLabel();
		this.updateModelBtnLabel();
		this.updateEffortBtn();
		this.updateModeBtnLabel();
		this.updateVaultToggleState();
		this.updateContextChip();
	}

	public setMode(newMode: "safe" | "edit"): void {
		if (this.mode === newMode) return;
		this.mode = newMode;
		this.updateModeBtnLabel();
		this.updateContinueAction();
		if (this.currentChatFile) {
			void this.plugin.aiStorage.updateChatMode(this.currentChatFile, newMode);
		}
	}

	private updateContinueAction(): void {
		const latestUser = [...this.messages].reverse().find(message => message.role === "user");
		const current = !!this.safeRequest && latestUser?.id === this.safeRequest.userId;
		const canContinue = this.mode === "edit" && !this.isGenerating && !this.inputEl?.value.trim() && !this.pendingQuote && current;
		const action = this.permissionAction;
		const inline = !!action && current && action.userId === this.safeRequest?.userId;
		if (action) {
			action.button.hidden = !inline || this.isGenerating;
			action.button.textContent = t(this.mode === "edit" ? "aiChatContinue" : "aiChatChooseMode");
			action.button.disabled = this.mode === "edit" && !canContinue;
			if (!current) this.permissionAction = null;
		}
		if (this.continueBtnEl) this.continueBtnEl.hidden = !canContinue || inline;
	}

	private prepareContinuation(): void {
		this.updateContinueAction();
		const latestUser = [...this.messages].reverse().find(message => message.role === "user");
		if (this.mode !== "edit" || this.isGenerating || this.inputEl?.value.trim() || this.pendingQuote || !this.safeRequest || latestUser?.id !== this.safeRequest.userId) return;
		const request = this.safeRequest;
		this.safeRequest = null;
		// Restore the original request verbatim: changing mode must not turn a question into an edit instruction.
		this.inputEl.value = request.text;
		this.pendingQuote = request.quote;
		this.chatScope = request.scope;
		this.pinnedContextFile = request.file;
		this.pinnedWebPage = request.page ? snapshotPage(request.page) : null;
		this.isContextPinned = !!request.file || !!request.page;
		this.contextExcluded = !request.file && !request.page;
		this.renderSelectionQuote();
		this.updateVaultToggleState();
		this.updateContextChip();
		this.autoResizeTextarea();
		this.updateSendButtonState();
		this.inputEl.focus();
	}

	public setChatScope(newScope: "active-note" | "vault"): void {
		if (this.chatScope === newScope) return;
		this.chatScope = newScope;
		this.updateVaultToggleState();
		this.updateContextChip();
		if (this.currentChatFile) {
			void this.plugin.aiStorage.updateChatScope(this.currentChatFile, newScope);
		}
	}

	private updateVaultToggleState(): void {
		if (this.pendingQuote || this.webTarget() || isConnectionProvider(this.selectedProvider)) {
			if (this.chatScope !== "active-note") {
				this.chatScope = "active-note";
				if (this.currentChatFile) {
					void this.plugin.aiStorage.updateChatScope(this.currentChatFile, "active-note");
				}
			}
			this.vaultToggleWrapper?.hide();
		} else this.vaultToggleWrapper?.show();
		if (this.vaultToggle !== null) {
			this.vaultToggle.setValue(this.chatScope === "vault");
		}
	}

	private autoResizeTextarea(): void {
		if (!this.inputEl) return;
		this.inputEl.setCssProps({ "--chat-input-height": "auto" });
		const newHeight = Math.min(Math.max(this.inputEl.scrollHeight, 28), 160);
		this.inputEl.setCssProps({ "--chat-input-height": `${newHeight}px` });
	}

	private updateProviderBtnLabel(): void {
		if (!this.providerBtnEl) return;
		this.providerBtnEl.empty();
		const def = ALL_AGENT_DEFS.find((d) => d.id === this.selectedProvider);
		const iconSpan = this.providerBtnEl.createSpan({ cls: "vault-code-pill-icon" });
		setIcon(iconSpan, def?.icon || "sparkles");
		this.providerBtnEl.createSpan({
			cls: "vault-code-pill-label",
			text: this.plugin.aiService.getProviderName(this.selectedProvider),
		});
		const chevronSpan = this.providerBtnEl.createSpan({ cls: "vault-code-pill-chevron" });
		setIcon(chevronSpan, "chevron-down");
	}

	private updateModelBtnLabel(): void {
		if (!this.modelBtnEl) return;
		this.modelBtnEl.empty();
		const def = ALL_AGENT_DEFS.find((d) => d.id === this.selectedProvider);
		const iconSpan = this.modelBtnEl.createSpan({ cls: "vault-code-pill-icon" });
		setIcon(iconSpan, def?.icon || "sparkles");

		const found =
			this.availableModels.find((m) => m.id === this.selectedModel) ||
			def?.models.find((m) => m.id === this.selectedModel);
		const label = this.selectedModel === "default" ? t("aiChatAgentDefault") : found ? found.displayName : this.selectedModel;
		this.modelBtnEl.createSpan({ cls: "vault-code-pill-label", text: label });
		this.modelBtnEl.setAttribute("title", this.selectedModel === "default" ? t("aiChatAgentDefaultDescription") : label);
		const loading = this.loadingProvider === this.selectedProvider;
		this.modelBtnEl.setAttribute("aria-busy", String(loading));
		if (loading) this.modelBtnEl.createSpan({ cls: "vault-code-badge-spinner" });

		const chevronSpan = this.modelBtnEl.createSpan({ cls: "vault-code-pill-chevron" });
		setIcon(chevronSpan, "chevron-down");
	}

	private updateEffortBtn(): void {
		if (!this.effortBtnEl) return;
		if (!supportsReasoningEffort(this.selectedProvider)) {
			this.effortBtnEl.hide();
			return;
		}
		this.effortBtnEl.show();
		this.effortBtnEl.empty();
		const iconSpan = this.effortBtnEl.createSpan({ cls: "vault-code-pill-icon" });
		setIcon(iconSpan, "brain");

		let labelText = t("aiChatEffortAuto");
		if (this.selectedReasoningEffort === "low") {
			labelText = t("aiChatEffortLow");
		} else if (this.selectedReasoningEffort === "medium") {
			labelText = t("aiChatEffortMedium");
		} else if (this.selectedReasoningEffort === "high") {
			labelText = t("aiChatEffortHigh");
		}

		this.effortBtnEl.createSpan({ cls: "vault-code-pill-label", text: labelText });
		const chevronSpan = this.effortBtnEl.createSpan({ cls: "vault-code-pill-chevron" });
		setIcon(chevronSpan, "chevron-down");
	}

	private updateModeBtnLabel(): void {
		if (!this.modeBtnEl) return;
		this.modeBtnEl.empty();
		const iconSpan = this.modeBtnEl.createSpan({ cls: "vault-code-pill-icon" });

		if (this.mode === "safe") {
			setIcon(iconSpan, "shield");
			this.modeBtnEl.createSpan({ cls: "vault-code-pill-label", text: t("aiChatModeSafe") });
			this.modeBtnEl.removeClass("is-mode-edit");
			this.modeBtnEl.addClass("is-mode-safe");
		} else {
			setIcon(iconSpan, "zap");
			this.modeBtnEl.createSpan({ cls: "vault-code-pill-label", text: t("aiChatModeEdit") });
			this.modeBtnEl.removeClass("is-mode-safe");
			this.modeBtnEl.addClass("is-mode-edit");
		}

		const chevronSpan = this.modeBtnEl.createSpan({ cls: "vault-code-pill-chevron" });
		setIcon(chevronSpan, "chevron-down");
	}

	private updateContextChip(force = false): void {
		if (!this.contextChipEl) return;
		if (this.pendingQuote) {
			if (this.lastRenderedContextKey !== "quote") {
				this.contextChipEl.empty();
				this.contextChipEl.hide();
				this.lastRenderedContextKey = "quote";
			}
			return;
		}
		const page = this.webTarget();
		if (page) { this.renderWebContext(page, force); return; }
		if (!this.isContextPinned && this.plugin.webViewerChat?.hasPage) { this.contextChipEl.hide(); this.lastRenderedContextKey = "web-unavailable"; return; }

		const activeFile = (this.isContextPinned && this.pinnedContextFile)
			? this.pinnedContextFile
			: this.app.workspace.getActiveFile();

		const isIgnored = activeFile && this.plugin ? this.plugin.isPathIgnored(activeFile.path) : false;
		const hasAttachedNote = !this.contextExcluded && !isIgnored && this.chatScope === "active-note" && activeFile;
		const currentOpen = this.app.workspace.getActiveFile();

		const cacheKey = JSON.stringify({
			hasAttached: Boolean(hasAttachedNote && activeFile),
			filePath: hasAttachedNote && activeFile ? activeFile.path : null,
			fileName: hasAttachedNote && activeFile ? activeFile.name : null,
			pinned: this.isContextPinned,
			openPath: !hasAttachedNote && currentOpen ? currentOpen.path : null,
			openName: !hasAttachedNote && currentOpen ? currentOpen.name : null,
		});

		if (!force && this.lastRenderedContextKey === cacheKey) {
			return;
		}
		this.lastRenderedContextKey = cacheKey;

		this.contextChipEl.empty();

		if (hasAttachedNote && activeFile) {
			this.contextChipEl.show();
			this.contextChipEl.removeClass("is-detached");

			const iconSpan = this.contextChipEl.createSpan({ cls: "vault-code-context-chip-icon" });
			setIcon(iconSpan, "file-code");

			const nameSpan = this.contextChipEl.createSpan({
				cls: "vault-code-context-chip-name",
				text: activeFile.name,
			});
			nameSpan.title = activeFile.path;

			// Pin button
			this.contextPinBtnEl = this.contextChipEl.createEl("button", {
				cls: `clickable-icon vault-code-context-chip-btn vault-code-context-pin-btn${this.isContextPinned ? " is-pinned" : ""}`,
				attr: {
					type: "button",
					"aria-label": this.isContextPinned
						? t("aiChatContextUnpin")
						: t("aiChatContextPin"),
				},
			});
			setIcon(this.contextPinBtnEl, "pin");
			this.contextPinBtnEl.addEventListener("click", (e) => {
				e.preventDefault();
				e.stopPropagation();
				this.togglePinContext(activeFile);
			});

			// Remove button
			const removeBtn = this.contextChipEl.createEl("button", {
				cls: "clickable-icon vault-code-context-chip-btn vault-code-context-remove-btn",
				attr: {
					type: "button",
					"aria-label": t("aiChatContextRemove"),
				},
			});
			setIcon(removeBtn, "x");
			removeBtn.addEventListener("click", (e) => {
				e.preventDefault();
				e.stopPropagation();
				this.removeContext();
			});
		} else {
			// Detached state: render 1-click re-attach button if an active note exists
			if (currentOpen) {
				this.contextChipEl.show();
				this.contextChipEl.addClass("is-detached");

				const attachBtn = this.contextChipEl.createEl("button", {
					cls: "vault-code-context-attach-btn",
					attr: {
						type: "button",
					},
				});
				const iconSpan = attachBtn.createSpan({ cls: "vault-code-context-attach-icon" });
				setIcon(iconSpan, "paperclip");
				attachBtn.createSpan({
					cls: "vault-code-context-attach-text",
					text: `${t("aiChatAttachActiveNote")}: ${currentOpen.name}`,
				});

				attachBtn.addEventListener("click", (e) => {
					e.preventDefault();
					e.stopPropagation();
					this.attachActiveFile();
				});
			} else {
				this.contextChipEl.hide();
			}
		}
	}

	public refreshWebContext(): void { this.updateVaultToggleState(); this.updateContextChip(true); }
	private webTarget(): WebPageTarget | null {
		if (this.isContextPinned) return this.pinnedWebPage ?? null;
		return this.plugin.webViewerChat?.target ?? null;
	}
	private renderWebContext(page: WebPageTarget, force: boolean): void {
		const key = JSON.stringify({ web: page.url, title: page.title, pinned: this.isContextPinned, excluded: this.contextExcluded });
		if (!force && this.lastRenderedContextKey === key) return;
		this.lastRenderedContextKey = key;
		this.contextChipEl.empty(); this.contextChipEl.show();
		this.contextChipEl.toggleClass("is-detached", this.contextExcluded);
		if (this.contextExcluded) {
			const attach = this.contextChipEl.createEl("button", { cls: "vault-code-context-attach-btn", text: `${t("aiChatAttachActiveNote")}: ${page.title}`, attr: { type: "button" } });
			attach.addEventListener("click", () => { this.contextExcluded = false; this.refreshWebContext(); });
			return;
		}
		setIcon(this.contextChipEl.createSpan({ cls: "vault-code-context-chip-icon" }), "globe");
		const name = this.contextChipEl.createSpan({ cls: "vault-code-context-chip-name", text: page.title }); name.title = page.url;
		const pin = this.contextChipEl.createEl("button", { cls: `clickable-icon vault-code-context-chip-btn${this.isContextPinned ? " is-pinned" : ""}`, attr: { type: "button", "aria-label": t(this.isContextPinned ? "aiChatContextUnpin" : "aiChatContextPin") } });
		setIcon(pin, "pin");
		pin.addEventListener("click", () => {
			if (this.isContextPinned) { this.pinnedWebPage = null; this.isContextPinned = false; this.refreshWebContext(); return; }
			const load = this.chatLoadId;
			pin.disabled = true;
			void page.read().then(snapshot => {
				if (load !== this.chatLoadId || this.contextExcluded || this.webTarget()?.url !== page.url) return;
				this.pinnedWebPage = snapshotPage(snapshot); this.pinnedContextFile = null; this.isContextPinned = true; this.refreshWebContext();
			}).catch(() => { new Notice(t("aiChatWebUnavailable")); }).finally(() => { pin.disabled = false; });
		});
		const remove = this.contextChipEl.createEl("button", { cls: "clickable-icon vault-code-context-chip-btn", attr: { type: "button", "aria-label": t("aiChatContextRemove") } });
		setIcon(remove, "x"); remove.addEventListener("click", () => this.removeContext());
	}

	private attachActiveFile(): void {
		this.contextExcluded = false;
		this.isContextPinned = false;
		this.pinnedContextFile = null;
		this.pinnedWebPage = null;
		if (this.chatScope !== "active-note") {
			this.setChatScope("active-note");
		}
		this.updateContextChip(true);
	}

	private togglePinContext(file: TFile): void {
		this.pinnedWebPage = null;
		this.isContextPinned = !this.isContextPinned;
		if (this.isContextPinned) {
			this.pinnedContextFile = file;
		} else {
			this.pinnedContextFile = null;
		}
		this.updateContextChip(true);
	}

	private removeContext(): void {
		this.contextExcluded = true;
		this.isContextPinned = false;
		this.pinnedContextFile = null;
		this.pinnedWebPage = null;
		this.updateContextChip(true);
	}

	private selectProvider(provider: AIProvider): void {
		if (!this.isEnabled() || this.isGenerating || this.selectedProvider === provider) return;
		this.modelPicker?.modal.close();
		this.modelPicker = undefined;
		this.selectedProvider = provider;
		this.conversationId = undefined;
		const def = ALL_AGENT_DEFS.find((d) => d.id === provider);
		const cached = this.plugin.aiService.getCachedModels?.(provider);
		this.availableModels = (cached && cached.length > 0)
			? cached
			: (def?.models || (provider === "antigravity" ? DEFAULT_AGY_MODELS : []));
		this.plugin.settings.aiProvider = provider;
		const remembered = this.plugin.settings.aiProviderLastModel?.[provider];
		this.selectedModel = remembered && remembered !== "auto" ? remembered : resolveOptimalModel(provider, this.availableModels);
		void this.plugin.saveSettings();
		this.updateProviderBtnLabel(); this.updateModelBtnLabel(); this.updateEffortBtn();
		this.updateVaultToggleState(); this.updateModeBtnLabel(); this.updateContextChip();
		void this.loadModelsForProvider(provider);
		if (this.currentChatFile) {
			void this.plugin.aiStorage.updateChatProvider(
				this.currentChatFile,
				provider,
				this.selectedModel,
				this.selectedReasoningEffort,
			);
		}
	}

	private showChatMenu(menu: Menu, event: MouseEvent): void {
		if (!this.isEnabled()) return;
		this.activeMenu?.hide();
		this.activeMenu = menu;
		menu.onHide(() => { if (this.activeMenu === menu) this.activeMenu = undefined; });
		menu.showAtMouseEvent(event);
	}

	private showProviderMenu(event: MouseEvent): void {
		if (!this.isEnabled() || this.isGenerating) return;
		const menu = createCustomMenu();
		menu.addItem((item) => item.setTitle(t("settingsAITabCLI")).setDisabled(true));
		for (const def of ALL_AGENT_DEFS.filter((d) => d.id !== "ollama")) {
			const label = getAgentDisplayName(def.id);
			let available = this.plugin.aiService.getCachedProviderAvailability(def.id);
			menu.addItem((item) => {
				const update = () => item.setTitle(available === false ? `${label} (${t("settingsAIAgentMissing")})` : label).setDisabled(available === false);
				update();
				item.setIcon(def.icon).setChecked(this.selectedProvider === def.id);
				item.onClick(() => { if (available !== false) this.selectProvider(def.id); });
				// Only check executable presence here, not every CLI's version and sign-in.
				void this.plugin.aiService.isProviderAvailable(def.id).then(value => { available = value; update(); }).catch(() => {});
			});
		}
		for (const [kind, label] of [["api", t("settingsAITabAPI")], ["local", t("settingsAITabLocal")]] as const) {
			const connections = this.plugin.settings.aiConnections.filter((c) => c.kind === kind);
			if (!connections.length) continue;
			menu.addSeparator();
			menu.addItem((item) => item.setTitle(label).setDisabled(true));
			for (const connection of connections) {
				menu.addItem((item) => item.setTitle(connection.name).setIcon(kind === "local" ? "server" : "cloud")
					.setChecked(this.selectedProvider === connectionProvider(connection.id)).onClick(() => this.selectProvider(connectionProvider(connection.id))));
			}
		}
		this.showChatMenu(menu, event);
	}

	private showModelMenu(event: MouseEvent): void {
		if (!this.isEnabled() || this.isGenerating) return;
		const provider = this.selectedProvider;
		const selectModel = (modelId: string) => {
			if (!this.isEnabled() || this.isGenerating || this.selectedProvider !== provider) return;
			this.selectedModel = modelId;
			if (!this.plugin.settings.aiProviderLastModel) this.plugin.settings.aiProviderLastModel = {};
			this.plugin.settings.aiProviderLastModel[provider] = modelId;
			void this.plugin.saveSettings();
			this.updateModelBtnLabel();
			if (this.currentChatFile) void this.plugin.aiStorage.updateChatModel(this.currentChatFile, modelId);
		};
		const models = this.modelsForPicker();
		const openPicker = () => {
			this.modelPicker?.modal.close();
			const modal = new ModelSuggestModal(this.app, models, this.selectedModel, model => selectModel(model.id), {
				allowCustom: !isConnectionProvider(provider),
				onRefresh: () => {
					if (!this.isEnabled() || this.selectedProvider !== provider) return;
					modal.setModels(this.modelsForPicker(), true);
					void this.loadModelsForProvider(provider, true);
				},
			});
			this.modelPicker = { provider, modal };
			modal.open();
			modal.setModels(models, true);
			void this.loadModelsForProvider(provider);
		};
		// Small discovered lists stay compact. Use the searchable picker while an
		// initial catalog is still unknown, so incoming results can appear live.
		if (models.length > 8 || (this.loadingProvider === provider && !models.some(model => model.id !== "default"))) {
			openPicker();
			return;
		}
		const menu = createCustomMenu();
		for (const model of models) {
			menu.addItem(item => item.setTitle(model.id === "default" ? t("aiChatAgentDefault") : model.displayName)
				.setChecked(this.selectedModel === model.id).onClick(() => selectModel(model.id)));
		}
		if (!isConnectionProvider(provider)) {
			menu.addSeparator();
			menu.addItem(item => item.setTitle(t("aiChatMoreModels")).setIcon("search").onClick(openPicker));
		}
		this.showChatMenu(menu, event);
	}

	private showEffortMenu(event: MouseEvent): void {
		const menu = createCustomMenu();

		const options: Array<{
			id: ReasoningEffort;
			title: string;
			icon: string;
		}> = [
			{ id: "auto", title: t("aiChatEffortAuto"), icon: "sparkles" },
			{ id: "low", title: t("aiChatEffortLow"), icon: "zap" },
			{ id: "medium", title: t("aiChatEffortMedium"), icon: "sliders" },
			{ id: "high", title: t("aiChatEffortHigh"), icon: "brain" },
		];

		for (const opt of options) {
			menu.addItem((item) => {
				item.setTitle(opt.title);
				item.setIcon(opt.icon);
				item.setChecked(this.selectedReasoningEffort === opt.id);
				item.onClick(() => {
					this.selectedReasoningEffort = opt.id;
					this.plugin.settings.aiReasoningEffort = opt.id;
					void this.plugin.saveSettings();
					this.updateEffortBtn();
					if (this.currentChatFile) {
						void this.plugin.aiStorage.updateChatEffort(this.currentChatFile, opt.id);
					}
				});
			});
		}

		this.showChatMenu(menu, event);
	}

	private showModeMenu(event: MouseEvent): void {
		if (!this.isEnabled() || this.isGenerating) return;
		const menu = createCustomMenu();

		menu.addItem((item) => {
			item.setTitle(t("aiChatModeSafe"));
			item.setIcon("shield");
			item.setChecked(this.mode === "safe");
			item.onClick(() => {
				this.setMode("safe");
			});
		});

		menu.addItem((item) => {
			item.setTitle(t("aiChatModeEdit"));
			item.setIcon("zap");
			item.setChecked(this.mode === "edit");
			item.onClick(() => {
				this.setMode("edit");
			});
		});

		this.showChatMenu(menu, event);
	}

	private openActiveChatAsNote(): void {
		if (this.currentChatFile) {
			const leaf = this.app.workspace.getLeaf("tab");
			void leaf.openFile(this.currentChatFile);
		}
	}

	private openHistoryModal(): void {
		new AIChatHistoryModal(this.app, this.plugin, (file) => {
			void this.loadChatFromFile(file);
		}).open();
	}

	public async loadChatFromFile(file: TFile): Promise<void> {
		if (!this.isEnabled()) return;
		const loadId = ++this.chatLoadId;
		this.cancelTitleRequest();
		this.autoTitlePending = false;
		this.safeRequest = null;
		this.stopGenerating();
		this.pendingQuote = null;
		this.renderSelectionQuote();
		try {
			const content = await this.app.vault.read(file);
			if (loadId !== this.chatLoadId) return;
			const parsed = this.plugin.aiStorage.parseChat(content, this.selectedModel);

			// Validate and follow recorded provider, fallback to setting's default if not available
			const recordedProvider = parsed.metadata.provider;
			const isAvailable = recordedProvider
				? await this.plugin.aiService.isProviderAvailable(recordedProvider)
				: false;
			if (loadId !== this.chatLoadId) return;
			this.currentChatFile = file;
			this.currentChatTitle = parsed.metadata.title;

			if (recordedProvider && isAvailable) {
				this.selectedProvider = recordedProvider;
				this.selectedModel = parsed.metadata.model || resolveOptimalModel(recordedProvider);
				this.conversationId = parsed.metadata.conversationId;
			} else {
				const fallbackProvider = this.plugin.settings.aiProvider || "antigravity";
				this.selectedProvider = fallbackProvider;
				const remembered = this.plugin.settings.aiProviderLastModel?.[fallbackProvider];
				this.selectedModel =
					remembered && remembered !== "auto"
						? remembered
						: resolveOptimalModel(fallbackProvider);
				this.conversationId = undefined;
				if (recordedProvider && !isAvailable) {
					console.warn(
						`Vault Code: Saved chat provider "${recordedProvider}" is unavailable; falling back to "${fallbackProvider}".`,
					);
				}
			}

			if (parsed.metadata.reasoning_effort) {
				this.selectedReasoningEffort = parsed.metadata.reasoning_effort;
			} else {
				this.selectedReasoningEffort = this.plugin.settings.aiReasoningEffort || "auto";
			}

			if (parsed.metadata.scope) {
				this.chatScope = parsed.metadata.scope;
			} else {
				this.chatScope = this.plugin.settings.aiScope || "active-note";
			}

			if (parsed.metadata.mode) {
				this.mode = parsed.metadata.mode;
			} else {
				this.mode = this.plugin.settings.aiMode || "safe";
			}

			this.messages = parsed.messages;
			this.isContextPinned = false;
			this.pinnedContextFile = null;
			this.pinnedWebPage = null;
			this.contextExcluded = false;
			this.lastRenderedContextKey = "";

			if (this.headerTitleEl) {
				this.headerTitleEl.setText(this.currentChatTitle);
				this.headerTitleEl.title = `${this.currentChatTitle} (${t("aiChatRenameChat")})`;
				this.headerTitleEl.addClass("is-editable");
			}
			this.updateProviderBtnLabel();
			this.updateModelBtnLabel();
			this.updateEffortBtn();
			void this.loadModelsForProvider(this.selectedProvider);
			this.updateVaultToggleState();
			this.updateModeBtnLabel();
			this.updateContextChip();
			this.openNoteBtnEl?.show();
			this.aiTitleButton?.show();

			this.renderMessages();
			this.inputEl?.focus();
		} catch (e) {
			if (loadId !== this.chatLoadId) return;
			console.error("Vault Code: Failed to load chat note", e);
			new Notice(t("aiChatNoticeDeleteFailed"));
		}
	}

	public startNewChat(): void {
		if (!this.isEnabled()) return;
		this.chatLoadId++;
		this.cancelTitleRequest();
		this.autoTitlePending = true;
		this.safeRequest = null;
		this.stopGenerating();
		this.pendingQuote = null;
		this.renderSelectionQuote();
		this.currentChatFile = null;
		this.currentChatTitle = t("aiChatNewChat");
		this.conversationId = undefined;
		this.messages = [];
		this.isContextPinned = false;
		this.pinnedContextFile = null;
		this.pinnedWebPage = null;
		this.contextExcluded = false;
		this.lastRenderedContextKey = "";
		this.headerTitleEl?.setText(t("askAI"));
		this.headerTitleEl?.removeAttribute("title");
		this.headerTitleEl?.removeClass("is-editable");
		this.openNoteBtnEl?.hide();
		this.aiTitleButton?.hide();
		this.chatScope = this.plugin.settings.aiScope || "active-note";
		this.mode = this.plugin.settings.aiMode || "safe";
		this.selectedProvider = this.plugin.settings.aiProvider || "antigravity";
		const remembered = this.plugin.settings.aiProviderLastModel?.[this.selectedProvider];
		this.selectedModel =
			remembered && remembered !== "auto"
				? remembered
				: resolveOptimalModel(this.selectedProvider);
		this.selectedReasoningEffort = this.plugin.settings.aiReasoningEffort || "auto";
		this.updateProviderBtnLabel();
		this.updateModelBtnLabel();
		this.updateEffortBtn();
		this.updateModeBtnLabel();
		void this.loadModelsForProvider(this.selectedProvider);
		this.updateVaultToggleState();
		this.updateContextChip();
		this.renderMessages();
		this.inputEl.focus();
	}

	public clearChat(): void {
		this.startNewChat();
	}

	public attachSelection(quote: SelectionQuote): void {
		if (quote.web) { this.pinnedContextFile = null; this.pinnedWebPage = null; this.isContextPinned = false; this.contextExcluded = false; }
		this.pendingQuote = quote;
		this.updateContinueAction();
		this.renderSelectionQuote();
		this.updateVaultToggleState();
		this.updateContextChip();
		this.focusInput();
	}

	private renderSelectionQuote(): void {
		if (!this.quoteContainerEl) return;
		this.quoteContainerEl.empty();
		const quote = this.pendingQuote;
		if (!quote) {
			this.inputEl?.setAttribute("placeholder", t("aiChatPlaceholder"));
			return;
		}
		this.inputEl?.setAttribute("placeholder", t("aiChatSelectionPlaceholder"));
		const row = this.quoteContainerEl.createDiv({ cls: "vault-code-chat-quote-row" });
		const details = row.createEl("details", { cls: "vault-code-chat-quote" });
		const summary = details.createEl("summary");
		const chevron = summary.createSpan({ cls: "vault-code-chat-quote-chevron" });
		setIcon(chevron, "chevron-right");
		const fileIcon = summary.createSpan({ cls: "vault-code-chat-quote-icon" });
		setIcon(fileIcon, quote.web ? "globe" : "file-text");
		summary.createSpan({
			text: quote.web?.title || quote.path.split("/").pop() || quote.path,
			cls: "vault-code-chat-quote-file",
			attr: { "aria-label": selectionLabel(quote) },
		});
		if (!quote.web && quote.startLine > 0) summary.createSpan({
			text: `L${quote.startLine}${quote.endLine === quote.startLine ? "" : `–${quote.endLine}`}`,
			cls: "vault-code-chat-quote-lines",
		});
		details.createEl("pre", { cls: "vault-code-chat-quote-preview", text: quote.text });
		const remove = row.createEl("button", {
			cls: "clickable-icon vault-code-chat-quote-remove",
			attr: { "aria-label": t("aiChatRemoveQuote") },
		});
		setIcon(remove, "x");
		remove.addEventListener("click", () => {
			this.pendingQuote = null;
			this.updateContinueAction();
			this.renderSelectionQuote();
			this.updateVaultToggleState();
			this.updateContextChip();
			this.focusInput();
		});
	}

	public hasPendingChatContent(): boolean {
		return this.isGenerating || this.messages.length > 0 || Boolean(this.inputEl?.value.trim()) || Boolean(this.pendingQuote);
	}

	public focusInput(): void {
		this.inputEl?.focus();
	}

	private disposeMessageRendering(): void {
		this.messageResizeObserver?.disconnect();
		for (const body of this.messagesContainerEl?.querySelectorAll<HTMLElement>(".vault-code-chat-msg-body") ?? []) disposeChatMarkdown(body, this);
	}

	private renderMessages(): void {
		if (!this.messagesContainerEl) return;
		this.disposeMessageRendering();
		this.messagesContainerEl.empty();

		if (this.messages.length === 0) {
			this.renderWelcome();
			return;
		}

		for (const msg of this.messages) {
			this.renderMessageBubble(msg);
		}

		this.scrollToBottom(true);
	}

	private renderWelcome(): void {
		const welcomeEl = this.messagesContainerEl.createDiv({
			cls: "vault-code-chat-welcome",
		});

		const iconEl = welcomeEl.createDiv({ cls: "vault-code-chat-welcome-icon" });
		setIcon(iconEl, "sparkles");

		welcomeEl.createEl("h3", {
			cls: "vault-code-chat-welcome-title",
			text: t("askAI"),
		});

		const subtitleEl = welcomeEl.createEl("p", {
			cls: "vault-code-chat-welcome-subtitle",
			text: t("aiChatWelcomeSubtitle"),
		});

		void this.plugin.aiService.detectAllAgents().then((agents) => {
			const anyInstalled = this.plugin.settings.aiConnections.length > 0 || agents.some((a) => a.id !== "ollama" && a.isInstalled);
			if (!anyInstalled) {
				subtitleEl.setText(
					t("aiChatConnectHint"),
				);
				const btn = welcomeEl.createEl("button", {
					cls: "mod-cta vault-code-welcome-settings-btn",
					text: t("aiChatOpenSettings"),
				});
				btn.addEventListener("click", () => {
					const appWithSetting = this.app as unknown as {
						setting?: { open: () => void; openTabById: (id: string) => void };
					};
					appWithSetting.setting?.open?.();
					appWithSetting.setting?.openTabById?.("vault-code");
				});
			}
		});
	}

	private renderMessageBubble(msg: ChatMessage): HTMLElement {
		const bubbleEl = this.messagesContainerEl.createDiv({
			cls: `vault-code-chat-msg is-${msg.role}`,
			attr: { "data-msg-id": msg.id },
		});

		const headerEl = bubbleEl.createDiv({ cls: "vault-code-chat-msg-header" });
		const roleWrapper = headerEl.createDiv({ cls: "vault-code-chat-msg-role" });
		const roleIcon = roleWrapper.createSpan({ cls: "vault-code-chat-msg-role-icon" });

		if (msg.role === "user") {
			setIcon(roleIcon, "user");
			roleWrapper.createSpan({ text: t("aiChatYou") });
		} else {
			setIcon(roleIcon, "sparkles");
			roleWrapper.createSpan({ text: t("aiChatAssistant") });
		}

		// Copy button on both user and assistant messages
		const copyBtn = headerEl.createEl("button", {
			cls: "clickable-icon vault-code-chat-msg-copy-btn",
			attr: { "aria-label": t("aiChatCopy") },
		});
		setIcon(copyBtn, "copy");
		copyBtn.addEventListener("click", () => {
			void navigator.clipboard.writeText(msg.content).then(() => {
				setIcon(copyBtn, "check");
				new Notice(t("aiChatCopied"));
				window.setTimeout(() => {
					setIcon(copyBtn, "copy");
				}, 1500);
			});
		});

		const bodyEl = bubbleEl.createDiv({ cls: "vault-code-chat-msg-body" });
		void this.renderMessageBody(msg.role === "assistant" ? extractEditProposal(msg.content)?.explanation || msg.content : msg.content, bodyEl);

		return bubbleEl;
	}

	private renderMessageBody(markdown: string, bodyEl: HTMLElement): Promise<void> {
		this.messageResizeObserver?.observe(bodyEl);
		return renderChatMarkdown(this.app, markdown, bodyEl, this.currentChatFile?.path || "", this).then(() => {
			if (this.messagesContainerEl?.contains(bodyEl)) this.scrollToBottom();
		});
	}

	private scheduleStreamingRender(msg: ChatMessage, bodyEl: HTMLElement): void {
		if (this.renderRafId !== null) return;

		this.renderRafId = window.requestAnimationFrame(() => {
			this.renderRafId = null;
			void this.renderMessageBody(extractEditProposal(msg.content)?.explanation || msg.content, bodyEl)
				.then(() => this.scrollToBottom());
		});
	}

	private scrollToBottom(force = false): void {
		if (force) this.followOutput = true;
		if (this.messagesContainerEl && this.followOutput) {
			this.messagesContainerEl.scrollTop = this.messagesContainerEl.scrollHeight;
		}
	}

	private async handleSubmit(): Promise<void> {
		if (!this.isEnabled() || this.isGenerating) return;

		const text = this.inputEl.value.trim();
		if (!text) return;
		// A mode or provider change while context/history loads applies to the next submission.
		const requestMode = this.mode;
		const requestProvider = this.selectedProvider;
		const requestModel = this.selectedModel;
		const requestEffort = this.selectedReasoningEffort;
		const requestScope = this.chatScope;
		const requestConversation = this.conversationId;
		const requestWeb = !this.pendingQuote && !this.contextExcluded ? this.webTarget() : null;
		const expectsWeb = !this.isContextPinned && !this.contextExcluded && !!this.plugin.webViewerChat?.hasPage;
		const submission = ++this.submissionId;
		this.safeRequest = null;
		const quote = this.pendingQuote;
		const messageText = quote ? quoteMessage(text, quote) : requestWeb ? webPageMessage(text, requestWeb) : text;
		this.pendingQuote = null;
		this.renderSelectionQuote();
		this.updateVaultToggleState();
		this.updateContextChip();

		this.inputEl.value = "";
		this.autoResizeTextarea();
		this.updateSendButtonState();

		// Add user message
		const userMsg: ChatMessage = {
			id: `user-${Date.now()}`,
			role: "user",
			content: messageText,
			timestamp: Date.now(),
		};
		this.messages.push(userMsg);

		// If this is the first message, clear welcome placeholder
		if (this.messages.length === 1) {
			this.messagesContainerEl.empty();
		}
		this.renderMessageBubble(userMsg);

		// Add assistant message with animated typing indicator
		const assistantMsg: ChatMessage = {
			id: `asst-${Date.now()}`,
			role: "assistant",
			content: "",
			timestamp: Date.now(),
		};
		this.messages.push(assistantMsg);
		const submittedMessages = this.messages;

		const asstBubbleEl = this.messagesContainerEl.createDiv({
			cls: "vault-code-chat-msg is-assistant",
			attr: { "data-msg-id": assistantMsg.id },
		});
		const asstHeaderEl = asstBubbleEl.createDiv({ cls: "vault-code-chat-msg-header" });
		const roleWrapper = asstHeaderEl.createDiv({ cls: "vault-code-chat-msg-role" });
		const roleIcon = roleWrapper.createSpan({ cls: "vault-code-chat-msg-role-icon" });
		setIcon(roleIcon, "sparkles");
		roleWrapper.createSpan({ text: t("aiChatAssistant") });

		const asstBodyEl = asstBubbleEl.createDiv({ cls: "vault-code-chat-msg-body" });
		this.currentTypingIndicatorEl = asstBodyEl.createDiv({ cls: "vault-code-typing-indicator" });
		this.currentTypingIndicatorEl.createSpan({ cls: "vault-code-typing-dot" });
		this.currentTypingIndicatorEl.createSpan({ cls: "vault-code-typing-dot" });
		this.currentTypingIndicatorEl.createSpan({ cls: "vault-code-typing-dot" });

		this.currentStreamingMsgEl = asstBubbleEl;
		this.followOutput = true;

		this.isGenerating = true;
		void this.persistChat();
		this.updateSendButtonState();
		this.scrollToBottom();

		// Gather context if active-note scope is active
		let activeFile: TFile | null = null;
		let activeContent = "";
		let selectedText = "";
		let selectionStart: number | undefined;
		let webPage: WebPageContext | undefined;

		if (quote?.web || requestWeb || (!quote && expectsWeb)) {
			try {
				if (quote?.web) webPage = { ...quote.web, text: quote.text };
				else if (requestWeb) webPage = await requestWeb.read();
				else throw new Error(t("aiChatWebUnavailable"));
			} catch {
				if (submission !== this.submissionId || !this.isGenerating) return;
				assistantMsg.content = chatErrorContent(t("aiChatWebUnavailable"), requestMode);
				this.currentTypingIndicatorEl?.remove(); this.currentTypingIndicatorEl = null;
				void this.renderMessageBody(assistantMsg.content, asstBodyEl);
				await this.ensureSubmittedChatFile(text, submission, submittedMessages);
				if (submission !== this.submissionId || !this.isGenerating) return;
				this.finishGenerating(); void this.persistChat(); return;
			}
		} else if (quote) {
			const file = this.app.vault.getAbstractFileByPath(quote.path);
			activeFile = !quote.rendered && file instanceof TFile ? file : null;
			activeContent = quote.source;
			selectedText = quote.text;
			selectionStart = quote.from;
		} else if (requestScope === "active-note" && !this.contextExcluded) {
			activeFile = (this.isContextPinned && this.pinnedContextFile)
				? this.pinnedContextFile
				: this.app.workspace.getActiveFile();
			const isIgnored = activeFile && this.plugin ? this.plugin.isPathIgnored(activeFile.path) : false;
			if (activeFile && !isIgnored) {
				try {
					activeContent = await this.app.vault.read(activeFile);
				} catch {
					if (submission !== this.submissionId || !this.isGenerating) return;
					assistantMsg.content = chatErrorContent(t("aiEditMissing"), this.mode);
					this.currentTypingIndicatorEl?.remove();
					this.currentTypingIndicatorEl = null;
					void this.renderMessageBody(assistantMsg.content, asstBodyEl);
					await this.ensureSubmittedChatFile(text, submission, submittedMessages);
					if (submission !== this.submissionId || !this.isGenerating) return;
					this.finishGenerating();
					void this.persistChat();
					return;
				}
				const editor = this.app.workspace.activeEditor?.editor;
				if (editor && this.app.workspace.getActiveFile()?.path === activeFile.path) {
					selectedText = editor.getSelection();
					selectionStart = editor.posToOffset(editor.getCursor("from"));
				}
			} else {
				activeFile = null;
			}
		}

		if (submission !== this.submissionId || !this.isGenerating) return;

		await this.ensureSubmittedChatFile(text, submission, submittedMessages);

		if (submission !== this.submissionId || !this.isGenerating) return;
		if (requestMode === "safe") {
			const contextQuote = quote || (activeFile && selectedText && selectionStart !== undefined
				? captureSelection(activeFile.path, activeContent, selectionStart, selectionStart + selectedText.length) : null);
			this.safeRequest = { userId: userMsg.id, text, file: activeFile, quote: contextQuote, scope: requestScope, page: webPage };
		}
		this.activeProcessHandle = this.plugin.aiService.sendMessage({
			prompt: messageText,
			webPage,
			contextInPrompt: Boolean(quote),
			history: this.messages.slice(0, -2).filter((m) => m.content.trim()).map((m) => ({ role: m.role, content: m.content })),
			provider: requestProvider,
			model: requestModel,
			reasoningEffort: requestEffort,
			scope: quote || webPage ? "active-note" : requestScope,
			mode: requestMode,
			conversationId: requestConversation,
			currentChatPath: this.currentChatFile?.path,
			activeFile,
			activeContent,
			selectedText,
			onInit: (convId: string) => {
				if (submission !== this.submissionId || !this.isGenerating) return;
				this.conversationId = convId;
			},
			onDelta: (delta: string) => {
				if (submission !== this.submissionId || !this.isGenerating) return;
				if (this.currentTypingIndicatorEl) {
					this.currentTypingIndicatorEl.remove();
					this.currentTypingIndicatorEl = null;
				}
				assistantMsg.content += delta;
				if (asstBodyEl) {
					this.scheduleStreamingRender(assistantMsg, asstBodyEl);
				}
			},
			onDone: (fullText: string) => {
				if (submission !== this.submissionId || !this.isGenerating) return;
				if (this.currentTypingIndicatorEl) {
					this.currentTypingIndicatorEl.remove();
					this.currentTypingIndicatorEl = null;
				}
				assistantMsg.content = fullText;
				if (this.renderRafId !== null) { window.cancelAnimationFrame(this.renderRafId); this.renderRafId = null; }
				const proposal = isConnectionProvider(requestProvider) ? extractEditProposal(fullText) : null;
				if (proposal && requestMode === "edit" && activeFile) {
					const file = activeFile;
					let proposedContent = proposal.content;
					const validSelection = !selectedText || (selectionStart !== undefined && activeContent.slice(selectionStart, selectionStart + selectedText.length) === selectedText);
					if (selectedText && selectionStart !== undefined) proposedContent = activeContent.slice(0, selectionStart) + proposal.content + activeContent.slice(selectionStart + selectedText.length);
					if (validSelection) {
						const review = asstHeaderEl.createEl("button", { text: t("aiEditReview"), cls: "vault-code-cli-details-button" });
						review.addEventListener("click", () => new AIEditReviewModal(this.app, file, activeContent, proposedContent, () => { review.disabled = true; review.setText(t("aiEditApplied")); }).open());
					}
				}
				if (asstBodyEl) {
					void this.renderMessageBody(proposal ? proposal.explanation || t("aiEditProposal") : assistantMsg.content, asstBodyEl)
						.then(() => this.scrollToBottom());
				}

				// Add copy button to assistant message
				const copyBtn = asstHeaderEl.createEl("button", {
					cls: "clickable-icon vault-code-chat-msg-copy-btn",
					attr: { "aria-label": t("aiChatCopy") },
				});
				setIcon(copyBtn, "copy");
				copyBtn.addEventListener("click", () => {
					void navigator.clipboard.writeText(assistantMsg.content).then(() => {
						setIcon(copyBtn, "check");
						new Notice(t("aiChatCopied"));
						window.setTimeout(() => setIcon(copyBtn, "copy"), 1500);
					});
				});

				this.finishGenerating();

				void this.persistChat();
				void this.generateChatTitle([
					{ role: "user", content: text },
					{ role: "assistant", content: proposal ? proposal.explanation : fullText },
				], requestProvider, requestModel);
			},
			onError: (err: Error) => {
				if (submission !== this.submissionId || !this.isGenerating) return;
				if (this.currentTypingIndicatorEl) {
					this.currentTypingIndicatorEl.remove();
					this.currentTypingIndicatorEl = null;
				}

				const isModelError = /model.*(?:not found|unknown|deprecated|discontinued|invalid|does not exist|unsupported)/i.test(err.message);
				if (isModelError && this.selectedProvider === requestProvider && this.selectedModel === requestModel) {
					const fallback = resolveOptimalModel(this.selectedProvider, this.availableModels);
					if (this.selectedModel !== fallback) {
						this.selectedModel = fallback;
						if (!this.plugin.settings.aiProviderLastModel) {
							this.plugin.settings.aiProviderLastModel = {};
						}
						this.plugin.settings.aiProviderLastModel[this.selectedProvider] = fallback;
						void this.plugin.saveSettings();
						this.updateModelBtnLabel();
						if (this.currentChatFile) {
							void this.plugin.aiStorage.updateChatModel(this.currentChatFile, fallback);
						}
						new Notice(t("aiChatNoticeModelOffShelf", fallback));
					}
				}

				assistantMsg.content = chatErrorContent(err.message, requestMode, assistantMsg.content);
				if (asstBodyEl) {
					if (this.renderRafId !== null) { window.cancelAnimationFrame(this.renderRafId); this.renderRafId = null; }
					void this.renderMessageBody(assistantMsg.content, asstBodyEl).then(() => {
						if (asstBodyEl.isConnected && this.messages.includes(assistantMsg) && this.safeRequest?.userId === userMsg.id && requestMode === "safe" && isChatPermissionError(err.message)) {
							const actions = asstBodyEl.createDiv({ cls: "vault-code-chat-error-actions" });
							const choose = actions.createEl("button", { text: t("aiChatChooseMode"), attr: { type: "button" } });
							if (this.permissionAction) this.permissionAction.button.hidden = true;
							this.permissionAction = { button: choose, userId: userMsg.id };
							choose.addEventListener("click", event => {
								if (this.permissionAction?.button !== choose || this.safeRequest?.userId !== userMsg.id) return;
								if (this.mode === "edit") this.prepareContinuation();
								else this.showModeMenu(event);
							});
							this.updateContinueAction();
						}
						this.scrollToBottom();
					});
				}
				this.finishGenerating();

				void this.persistChat();
			},
		});
	}

	private async ensureSubmittedChatFile(title: string, submission: number, submittedMessages: ChatMessage[]): Promise<void> {
		if (!this.currentChatFile) {
			this.currentChatTitle = Array.from(title).slice(0, 50).join("");
			const folder = this.plugin.settings.aiChatFolder || "agent-chats";
			const metadata: ChatMetadata = {
				title: this.currentChatTitle, created: this.plugin.aiStorage.formatDateTime(),
				provider: this.selectedProvider, model: this.selectedModel,
				reasoning_effort: supportsReasoningEffort(this.selectedProvider) ? this.selectedReasoningEffort : undefined,
				scope: this.chatScope, mode: this.mode, conversationId: this.conversationId,
			};
			let creation = this.pendingChatFiles.get(submittedMessages);
			if (!creation) {
				creation = this.plugin.aiStorage.createChatNote(
					folder,
					this.currentChatTitle,
					submittedMessages,
					{
						provider: this.selectedProvider,
						model: this.selectedModel,
						reasoning_effort: supportsReasoningEffort(this.selectedProvider)
							? this.selectedReasoningEffort
							: undefined,
						scope: this.chatScope,
						mode: this.mode,
						conversationId: this.conversationId,
					},
				);
				this.pendingChatFiles.set(submittedMessages, creation);
			}
			try {
				const createdChat = await creation;
				if (submission !== this.submissionId || !this.isGenerating) {
					await this.persistChat(createdChat, metadata, submittedMessages);
					if (this.messages !== submittedMessages || this.currentChatFile) return;
				}
				this.currentChatFile = createdChat;
				this.currentChatTitle = metadata.title;
				if (this.headerTitleEl) {
					this.headerTitleEl.setText(this.currentChatTitle);
					this.headerTitleEl.title = `${this.currentChatTitle} (${t("aiChatRenameChat")})`;
					this.headerTitleEl.addClass("is-editable");
				}
				this.openNoteBtnEl?.show();
				this.aiTitleButton?.show();
			} catch (e) {
				console.error("Vault Code: Failed to create chat note", e);
			} finally {
				this.pendingChatFiles.delete(submittedMessages);
			}
		}
	}

	/** Snapshot each save before queueing it so switching chats cannot redirect it. */
	private persistChat(file = this.currentChatFile, metadata?: ChatMetadata, messages = this.messages): Promise<void> {
		if (!file || !messages?.length) return Promise.resolve();
		const snapshot = messages.map(message => ({ ...message }));
		const properties: ChatMetadata = metadata ?? {
			title: this.currentChatTitle, created: this.plugin.aiStorage.formatDateTime(),
			provider: this.selectedProvider, model: this.selectedModel,
			reasoning_effort: supportsReasoningEffort(this.selectedProvider) ? this.selectedReasoningEffort : undefined,
			scope: this.chatScope, mode: this.mode, conversationId: this.conversationId,
		};
		this.chatSaveTask = (this.chatSaveTask ?? Promise.resolve())
			.then(() => this.plugin.aiStorage.updateChatNote(file, properties, snapshot))
			.catch((error: unknown) => { console.error("Vault Code: Failed to save chat history", error); });
		return this.chatSaveTask;
	}

	private stopGenerating(): void {
		const wasGenerating = this.isGenerating;
		this.safeRequest = null;
		this.submissionId++;
		if (this.renderRafId !== null) {
			window.cancelAnimationFrame(this.renderRafId);
			this.renderRafId = null;
		}
		if (this.activeProcessHandle) {
			this.activeProcessHandle.kill();
			this.activeProcessHandle = null;
		}
		if (this.currentTypingIndicatorEl) {
			this.currentTypingIndicatorEl.remove();
			this.currentTypingIndicatorEl = null;
		}
		if (this.isGenerating && this.currentStreamingMsgEl) {
			const message = this.messages.find(msg => msg.id === this.currentStreamingMsgEl?.getAttribute("data-msg-id"));
			const body = this.currentStreamingMsgEl.querySelector<HTMLElement>(".vault-code-chat-msg-body");
			if (message) {
				if (!message.content.trim()) message.content = t("aiChatStopped");
				if (body) void this.renderMessageBody(message.content, body);
			}
		}

		if (wasGenerating) void this.persistChat();
		this.finishGenerating();
	}

	private finishGenerating(): void {
		this.isGenerating = false;
		this.activeProcessHandle = null;
		this.currentStreamingMsgEl = null;
		this.currentTypingIndicatorEl = null;
		this.updateSendButtonState();
		this.scrollToBottom();
	}

	private updateSendButtonState(): void {
		this.updateContinueAction();
		if (!this.sendBtnEl) return;
		this.sendBtnEl.empty();

		if (this.isGenerating) {
			setIcon(this.sendBtnEl, "square");
			this.sendBtnEl.setAttribute("aria-label", t("aiChatStop"));
			this.sendBtnEl.addClass("is-generating");
			this.sendBtnEl.removeClass("has-input");
		} else {
			setIcon(this.sendBtnEl, "send");
			this.sendBtnEl.setAttribute("aria-label", t("aiChatSend"));
			this.sendBtnEl.removeClass("is-generating");
			const hasText = (this.inputEl?.value || "").trim().length > 0;
			if (hasText) {
				this.sendBtnEl.addClass("has-input");
			} else {
				this.sendBtnEl.removeClass("has-input");
			}
		}
	}
}
