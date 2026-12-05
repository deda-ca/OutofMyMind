// Never to the model (docs/vault.md): every tool result and every log record goes through this filter, which replaces
// any secret the Vault holds with `[from the Vault: <name>]`. The Vault tells it its secrets while it is unlocked, and
// forgets them when it locks. Short ones are left out, so "1234" doesn't blank every number.

/** The shortest secret replaced. */
export const FILTER_MIN_LENGTH = 6;

/** The secrets to replace, by the Vault entry they are from. */
export class SecretFilter {
    private readonly entries = new Map<string, { label: string; values: string[] }>();
    /** Every value and its label, longest first (a password that holds another is replaced whole). */
    private list: { value: string; label: string }[] = [];

    /** The entry's secrets now (replacing what it had): `name` is what the replacement says, and `from` where it came from. */
    public set(id: string, name: string, values: readonly string[], from = 'the Vault'): void {
        const kept = [...new Set(values.filter((value) => value.length >= FILTER_MIN_LENGTH))];
        if (kept.length) this.entries.set(id, { label: `[from ${from}: ${name}]`, values: kept });
        else this.entries.delete(id);
        this.rebuild();
    }

    public remove(id: string): void {
        if (this.entries.delete(id)) this.rebuild();
    }

    /** Forgets every secret (the Vault locked). */
    public clear(): void {
        this.entries.clear();
        this.list = [];
    }

    /** How many secrets it replaces. */
    public get size(): number {
        return this.list.length;
    }

    /** The text with every secret replaced: as it is, and as JSON writes it (a password with a quote, in a log line). */
    public apply(text: string): string {
        if (this.list.length === 0 || !text) return text;
        let out = text;
        for (const { value, label } of this.list) if (out.includes(value)) out = out.split(value).join(label);
        return out;
    }

    private rebuild(): void {
        const list: { value: string; label: string }[] = [];
        for (const { label, values } of this.entries.values())
            for (const value of values) {
                list.push({ value, label });
                const escaped = JSON.stringify(value).slice(1, -1);
                if (escaped !== value) list.push({ value: escaped, label });
            }
        this.list = list.sort((a, b) => b.value.length - a.value.length);
    }
}
