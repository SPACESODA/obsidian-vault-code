import type { DataAdapter } from "obsidian";
import { ICON_ARTWORK_SIZE } from "./icon-pack-data";
import { IconPackArtwork } from "./icon-packs";

type CacheAdapter = Pick<DataAdapter, "stat" | "readBinary" | "writeBinary" | "rename" | "remove"> & Partial<Pick<DataAdapter, "list">>;
const RETRY_DELAYS = [30_000, 120_000, 600_000, 1_800_000];

export class IconArtworkCache {
	private stopped = false;
	private busy = false;
	private complete = false;
	private failures = 0;
	private timer?: number;
	private pendingWrite?: ArrayBuffer;
	private cleaned = false;

	constructor(
		private readonly adapter: CacheAdapter,
		private readonly path: string,
		/** Download sources in order of preference. Each result is verified before it is used. */
		private readonly sources: readonly (() => Promise<ArrayBuffer | undefined>)[],
		private readonly ready: (artwork: IconPackArtwork) => void,
	) {}

	start(): void {
		if (this.stopped || this.busy || this.complete) return;
		window.clearTimeout(this.timer);
		this.busy = true;
		void this.load().then(success => {
			this.busy = false;
			this.complete = success;
			if (!success && !this.stopped) {
				const delay = RETRY_DELAYS[Math.min(this.failures++, RETRY_DELAYS.length - 1)];
				this.timer = window.setTimeout(() => this.start(), delay);
			}
		});
	}

	stop(): void {
		this.stopped = true;
		window.clearTimeout(this.timer);
		this.pendingWrite = undefined;
	}

	private async load(): Promise<boolean> {
		try {
			if (!this.cleaned) {
				this.cleaned = true;
				await this.removeLeftovers();
			}
			if (!this.pendingWrite) {
				const cached = await this.readCache().catch(() => undefined);
				if (this.stopped) return false;
				if (cached) {
					this.ready(cached);
					return true;
				}
				const downloaded = await this.fetchVerified();
				if (!downloaded || this.stopped) return false;
				this.ready(downloaded.artwork);
				this.pendingWrite = downloaded.bytes;
			}
			const bytes = this.pendingWrite;
			if (!bytes || this.stopped) return false;
			await this.writeCache(bytes);
			this.pendingWrite = undefined;
			return true;
		} catch {
			return false;
		}
	}

	/** Tries each source in turn, moving on when one fails or returns a file that doesn't match the checksum. */
	private async fetchVerified(): Promise<{ artwork: IconPackArtwork; bytes: ArrayBuffer } | undefined> {
		for (const source of this.sources) {
			if (this.stopped) return undefined;
			const bytes = await source().catch(() => undefined);
			const artwork = bytes && await IconPackArtwork.verify(bytes).catch(() => undefined);
			if (artwork && bytes) return { artwork, bytes };
		}
		return undefined;
	}

	/** A save interrupted by a crash or quit can leave a temporary file behind; remove it on the next start. */
	private async removeLeftovers(): Promise<void> {
		const folder = this.path.includes("/") ? this.path.slice(0, this.path.lastIndexOf("/")) : "";
		const listing = await this.adapter.list?.(folder).catch(() => undefined);
		for (const file of listing?.files ?? []) {
			if (file.startsWith(this.path + ".") && file.endsWith(".tmp")) await this.adapter.remove(file).catch(() => {});
		}
	}

	private async readCache(): Promise<IconPackArtwork | undefined> {
		const stat = await this.adapter.stat(this.path);
		if (stat?.type !== "file" || stat.size !== ICON_ARTWORK_SIZE) return;
		return IconPackArtwork.verify(await this.adapter.readBinary(this.path));
	}

	private async writeCache(bytes: ArrayBuffer): Promise<void> {
		const temporary = this.path + "." + crypto.randomUUID() + ".tmp";
		try {
			await this.adapter.writeBinary(temporary, bytes);
			try {
				await this.adapter.rename(temporary, this.path);
			} catch {
				// Some adapters refuse to replace an existing file. Readers verify the cache
				// before displaying it, including if this replacement is interrupted.
				if (!await this.readCache().catch(() => undefined)) await this.adapter.writeBinary(this.path, bytes);
			}
		} finally {
			await this.adapter.remove(temporary).catch(() => {});
		}
	}
}
