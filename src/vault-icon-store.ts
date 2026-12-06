import type { DataAdapter } from "obsidian";
import { normalizeVaultIcons, type VaultIcon } from "./vault-icons-data";

type Assignments = Record<string, VaultIcon>;
type IconStorageAdapter = Pick<DataAdapter, "exists" | "read" | "write" | "process" | "copy" | "remove">;

export class VaultIconStore {
	private source: string | null | undefined;

	constructor(private adapter: IconStorageAdapter, private file: string) {}

	async load(legacy: Assignments): Promise<Assignments> {
		if (!await this.adapter.exists(this.file)) {
			this.source = null;
			if (Object.keys(legacy).length) {
				try { await this.save(legacy); }
				catch (error) {
					this.source = undefined;
					throw error;
				}
			}
			return legacy;
		}

		return this.loadSource(await this.adapter.read(this.file));
	}

	async reloadIfChanged(): Promise<Assignments | undefined> {
		const source = await this.adapter.read(this.file);
		return source === this.source ? undefined : this.loadSource(source);
	}

	private loadSource(source: string): Assignments {
		const data = JSON.parse(source.replace(/^\uFEFF/, "")) as { version?: unknown; assignments?: unknown } | null;
		if (data?.version !== 1 || !data.assignments || typeof data.assignments !== "object" || Array.isArray(data.assignments)) {
			throw new Error("Invalid icon assignments file");
		}
		const assignments = normalizeVaultIcons(data).assignments;
		if (Object.keys(assignments).length !== Object.keys(data.assignments).length) {
			throw new Error("Invalid icon assignment");
		}
		this.source = source;
		return assignments;
	}

	async save(assignments: Assignments): Promise<void> {
		const expected = this.source;
		if (expected === undefined) throw new Error("Icon assignments could not be loaded");
		const source = JSON.stringify({ version: 1, assignments }, null, 2) + "\n";
		if (expected === null) {
			if (!Object.keys(assignments).length) return;
			const temporary = this.file + "." + Date.now() + "-" + Math.random().toString(36).slice(2) + ".tmp";
			try {
				await this.adapter.write(temporary, source);
				// Copy fails if a restored or synced file appeared after startup.
				await this.adapter.copy(temporary, this.file);
				if (await this.adapter.read(this.file) !== source) throw new Error("Could not verify icon assignments");
			} finally {
				await this.adapter.remove(temporary).catch(() => {});
			}
		} else {
			await this.adapter.process(this.file, current => {
				if (current !== expected) throw new Error("Icon assignments changed on disk");
				return source;
			});
		}
		this.source = source;
	}
}
