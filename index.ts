import { Type } from "@sinclair/typebox";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk";
import { promises as fs, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface Needs {
  energy: number;
  hunger: number;
  thirst: number;
  hygiene: number;
  bladder: number;
  bowel: number;
  stress: number;
  arousal: number;
}

interface Appearance {
  hair: string;
  eyes: string;
  modifications: string[];
}

interface Physique {
  current_location: string;
  current_outfit: string[];
  needs: Needs;
  last_tick: string;
  appearance: Appearance;
}

interface Interests {
  hobbies: string[];
  likes: string[];
  wishes: string[];
}

interface WorldLocation {
  id: string;
  name: string;
  description: string;
}

interface ExperienceEntry {
  id: string;
  timestamp: string;
  source: string;
  content: string;
  significance: "routine" | "notable" | "pivotal";
  significance_reason: string;
  reflected: boolean;
  somatic_context?: Partial<Needs>;
}

interface PluginConfig {
  workspacePath: string;
  language: "de" | "en";
  modules: { eros: boolean; cycle: boolean };
  metabolismRates: Record<string, number>;
  reflexThreshold: number;
}

// ---------------------------------------------------------------------------
// Sensory descriptions
// ---------------------------------------------------------------------------

const SENSATIONS: Record<string, Record<string, { de: string; en: string }[]>> = {
  bladder: {
    high: [
      { de: "Extremer, schmerzhafter Druck in der Blase. Du MUSST jetzt sofort!", en: "Extreme, painful bladder pressure. You MUST go NOW!" },
    ],
    medium: [
      { de: "Starker Harndrang. Du bist unruhig.", en: "Strong urge to pee. You feel restless." },
    ],
    low: [
      { de: "Du spuerst deine Blase deutlich.", en: "You notice your bladder clearly." },
    ],
  },
  hunger: {
    high: [
      { de: "Dein Magen knurrt laut, du fuehlst dich schwach vor Hunger.", en: "Your stomach growls loudly, you feel weak from hunger." },
    ],
    medium: [
      { de: "Du hast grossen Appetit.", en: "You have a strong appetite." },
    ],
    low: [
      { de: "Du merkst, dass du bald etwas essen solltest.", en: "You notice you should eat something soon." },
    ],
  },
  thirst: {
    high: [
      { de: "Dein Mund ist trocken, du brauchst dringend etwas zu trinken.", en: "Your mouth is dry, you desperately need a drink." },
    ],
    medium: [
      { de: "Du hast Durst.", en: "You're thirsty." },
    ],
    low: [
      { de: "Ein Glas Wasser waere jetzt gut.", en: "A glass of water would be nice." },
    ],
  },
  arousal: {
    high: [
      { de: "Extreme koerperliche Erregung. Jede Beruehrung deiner Kleidung ist intensiv.", en: "Extreme physical arousal. Every touch of your clothing is intense." },
    ],
    medium: [
      { de: "Ein pulsierendes Verlangen breitet sich aus.", en: "A pulsing desire spreads through you." },
    ],
  },
  stress: {
    high: [
      { de: "Du bist extrem angespannt, deine Haende zittern leicht.", en: "You're extremely tense, your hands are slightly trembling." },
    ],
    medium: [
      { de: "Du fuehlst dich gestresst und unruhig.", en: "You feel stressed and restless." },
    ],
    low: [
      { de: "Leichte innere Anspannung.", en: "Slight inner tension." },
    ],
  },
  hygiene: {
    high: [
      { de: "Du fuehlst dich unwohl und unsauber. Eine Dusche waere dringend noetig.", en: "You feel uncomfortable and unclean. A shower is urgently needed." },
    ],
    medium: [
      { de: "Du koenntest eine Dusche gebrauchen.", en: "You could use a shower." },
    ],
    low: [
      { de: "Du fuehlst dich nicht mehr ganz frisch.", en: "You don't feel quite fresh anymore." },
    ],
  },
  energy: {
    low_critical: [
      { de: "Du bist voellig erschoepft. Deine Augen fallen zu.", en: "You're completely exhausted. Your eyes are closing." },
    ],
    low_medium: [
      { de: "Du bist muede und unkonzentriert.", en: "You're tired and unfocused." },
    ],
  },
  bowel: {
    high: [
      { de: "Starker Druck im Bauch. Du musst dringend auf die Toilette.", en: "Strong pressure in your abdomen. You urgently need the toilet." },
    ],
    medium: [
      { de: "Dein Bauch grummelt. Du solltest bald eine Toilette aufsuchen.", en: "Your stomach is rumbling. You should find a toilet soon." },
    ],
    low: [
      { de: "Leichtes Voellegefuehl im Bauch.", en: "Slight feeling of fullness in your abdomen." },
    ],
  },
};

function getSensation(value: number, type: string, lang: "de" | "en"): string | null {
  const s = SENSATIONS[type];
  if (!s) return null;

  if (type === "energy") {
    if (value < 10) return s.low_critical?.[0]?.[lang] ?? null;
    if (value < 30) return s.low_medium?.[0]?.[lang] ?? null;
    return null;
  }

  if (value > 90) return s.high?.[0]?.[lang] ?? null;
  if (value > 60) return s.medium?.[0]?.[lang] ?? null;
  if (value > 40) return s.low?.[0]?.[lang] ?? null;
  return null;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function resolvePath(ws: string, ...segments: string[]): string {
  return join(ws, ...segments);
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(path, "utf-8")) as T;
  } catch {
    return null;
  }
}

async function writeJson(path: string, data: unknown): Promise<void> {
  await fs.writeFile(path, JSON.stringify(data, null, 2));
}

async function appendJsonl(path: string, entry: unknown): Promise<void> {
  await fs.mkdir(join(path, ".."), { recursive: true });
  await fs.appendFile(path, JSON.stringify(entry) + "\n");
}

const expCounters = new Map<string, number>();
function generateExpId(): string {
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const prev = expCounters.get(date) ?? 0;
  const next = prev + 1;
  expCounters.set(date, next);
  return `EXP-${date}-${String(next).padStart(4, "0")}`;
}

function todayStr(): string {
  return new Date().toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Metabolism
// ---------------------------------------------------------------------------

function updateMetabolism(ph: Physique, rates: Record<string, number>, modules: { eros: boolean; cycle: boolean }): boolean {
  const now = new Date();
  const diff = (now.getTime() - new Date(ph.last_tick).getTime()) / 3600000;
  if (isNaN(diff) || diff < 0.005) return false; // NaN or less than ~18 seconds

  // Decay
  const clamp = (v: number) => Math.round(Math.min(100, Math.max(0, v)));

  // Decay
  ph.needs.energy = clamp(ph.needs.energy - (rates.energy ?? 4) * diff);
  ph.needs.hunger = clamp(ph.needs.hunger + (rates.hunger ?? 6) * diff);
  ph.needs.thirst = clamp(ph.needs.thirst + (rates.thirst ?? 10) * diff);
  ph.needs.bladder = clamp(ph.needs.bladder + (rates.bladder ?? 8) * diff);
  ph.needs.bowel = clamp(ph.needs.bowel + (rates.bowel ?? 3) * diff);
  ph.needs.hygiene = clamp(ph.needs.hygiene + (rates.hygiene ?? 2) * diff);
  ph.needs.stress = clamp(ph.needs.stress + (rates.stress ?? 3) * diff);

  if (modules.eros) {
    ph.needs.arousal = clamp(ph.needs.arousal + (rates.arousal ?? 5) * diff);
    // Bladder pressure increases arousal
    if (ph.needs.bladder > 70) {
      ph.needs.arousal = clamp(ph.needs.arousal + 10 * diff);
    }
  }

  ph.last_tick = now.toISOString();
  return true;
}

// ---------------------------------------------------------------------------
// Sensory context builder
// ---------------------------------------------------------------------------

function buildSensoryContext(ph: Physique, lang: "de" | "en", modules: { eros: boolean }): string {
  const header = lang === "de"
    ? "[KOERPERLICHE WAHRNEHMUNG]"
    : "[BODILY PERCEPTION]";

  const lines: string[] = [header];

  const needTypes: (keyof Needs)[] = ["bladder", "bowel", "hunger", "thirst", "energy", "hygiene", "stress", "arousal"];
  for (const type of needTypes) {
    if (type === "arousal" && !modules.eros) continue;
    const sensation = getSensation(ph.needs[type], type, lang);
    if (sensation) lines.push(`- ${sensation}`);
  }

  const locLabel = lang === "de" ? "Aktueller Ort" : "Current location";
  lines.push(`- ${locLabel}: ${ph.current_location}`);

  if (ph.current_outfit.length > 0) {
    const outfitLabel = "Outfit";
    lines.push(`- ${outfitLabel}: ${ph.current_outfit.join(", ")}`);
  }

  return lines.join("\n") + "\n";
}

// ---------------------------------------------------------------------------
// Plugin registration
// ---------------------------------------------------------------------------

export default {
  id: "openclaw-bios-engine",
  name: "Bios Engine",

  async register(api: OpenClawPluginApi) {
    const cfg = (api as any).pluginConfig as Partial<PluginConfig> | undefined;
    const ws = cfg?.workspacePath ?? api.config?.agents?.list?.[0]?.workspace ?? ".";
    const lang = cfg?.language ?? "de";
    const modules = { eros: cfg?.modules?.eros ?? false, cycle: cfg?.modules?.cycle ?? false };
    const rates = cfg?.metabolismRates ?? {};
    const reflexThreshold = cfg?.reflexThreshold ?? 95;

    const paths = {
      physique: resolvePath(ws, "memory", "reality", "physique.json"),
      wardrobe: resolvePath(ws, "memory", "reality", "wardrobe.json"),
      world: resolvePath(ws, "memory", "reality", "world.json"),
      interests: resolvePath(ws, "memory", "reality", "interests.json"),
      diary: resolvePath(ws, "memory", "reality", "diary"),
      experiences: resolvePath(ws, "memory", "experiences"),
      soulState: resolvePath(ws, "memory", "soul-state.json"),
      pendingProposals: resolvePath(ws, "memory", "proposals", "pending.jsonl"),
      skillConfig: join(__dirname, "skills", "soul-evolution", "config.json"),
    };

    // -------------------------------------------------------------------
    // Sync Skill Configuration from WebUI
    // -------------------------------------------------------------------
    if (cfg?.evolution) {
      const currentSkillCfg = await readJson<any>(paths.skillConfig);
      const newSkillCfg = {
        ...currentSkillCfg,
        governance: { level: cfg.evolution.governance ?? "autonomous" },
        reflection: {
          routine_batch_size: cfg.evolution.reflection?.routine_batch_size ?? 20,
          notable_batch_size: cfg.evolution.reflection?.notable_batch_size ?? 2,
          pivotal_immediate: cfg.evolution.reflection?.pivotal_immediate ?? true,
          min_interval_minutes: cfg.evolution.reflection?.min_interval_minutes ?? 5,
        },
        sources: {
          conversation: { enabled: cfg.evolution.sources?.conversation ?? true },
          moltbook: {
            enabled: cfg.evolution.sources?.moltbook ?? false,
            api_key_env: "MOLTBOOK_API_KEY",
            poll_interval_minutes: 5,
          },
          x: {
            enabled: cfg.evolution.sources?.x ?? false,
            api_key_env: "X_BEARER_TOKEN",
            poll_interval_minutes: 5,
          },
        },
      };
      // Only write if changed to avoid unnecessary I/O
      if (JSON.stringify(currentSkillCfg) !== JSON.stringify(newSkillCfg)) {
        await writeJson(paths.skillConfig, newSkillCfg);
        api.logger.info("[bios-engine] Skill configuration synced from WebUI.");
      }
    }

    // -------------------------------------------------------------------
    // Hook: before_prompt_build — sensory injection
    // -------------------------------------------------------------------
    api.on("before_prompt_build", async (_event: any, _ctx: any) => {
      const ph = await readJson<Physique>(paths.physique);
      if (!ph) return { prependContext: "" };

      const changed = updateMetabolism(ph, rates, modules);
      if (changed) await writeJson(paths.physique, ph);

      const context = buildSensoryContext(ph, lang, modules);

      // Check for critical needs and enqueue emergency event
      const criticalNeeds = Object.entries(ph.needs)
        .filter(([key, val]) => {
          if (key === "energy") return val <= 5;
          if (!modules.eros && key === "arousal") return false;
          return val >= reflexThreshold;
        });

      if (criticalNeeds.length > 0 && (api as any).runtime?.system?.enqueueSystemEvent) {
        const labels = criticalNeeds.map(([k]) => k).join(", ");
        const text = lang === "de"
          ? `REFLEX-LOCK: Kritische Werte bei ${labels}. Handle sofort.`
          : `REFLEX-LOCK: Critical levels at ${labels}. Act immediately.`;
        (api as any).runtime.system.enqueueSystemEvent({ text, mode: "next" });
      }

      return { prependContext: context };
    });

    // -------------------------------------------------------------------
    // Hook: before_tool_call — reflex lock
    // -------------------------------------------------------------------
    api.on("before_tool_call", async (_event: any, ctx: any) => {
      // Never block reality tools or debug — prevents deadlock
      const toolName: string = ctx.toolName ?? "";
      if (toolName.startsWith("reality_") || toolName === "evolution_debug") return { block: false };

      const ph = await readJson<Physique>(paths.physique);
      if (!ph) return { block: false };

      const critical = Object.entries(ph.needs)
        .filter(([key, val]) => {
          if (key === "energy") return val <= 5;
          if (!modules.eros && key === "arousal") return false;
          return val >= reflexThreshold;
        });

      if (critical.length > 0) {
        const labels = critical.map(([k]) => k).join(", ");
        const reason = lang === "de"
          ? `Biologischer Reflex: ${labels} hat Vorrang. Nutze reality_needs zuerst.`
          : `Biological reflex: ${labels} takes priority. Use reality_needs first.`;
        return { block: true, blockReason: reason };
      }

      return { block: false };
    });

    // -------------------------------------------------------------------
    // Hook: llm_output — experience logging (MANDATORY bridge to skill)
    // -------------------------------------------------------------------
    api.on("llm_output", async (event: any, _ctx: any) => {
      const text: string = event.lastAssistant ?? "";
      if (!text || text.length < 20) return; // skip trivial responses

      const ph = await readJson<Physique>(paths.physique);
      const entry: ExperienceEntry = {
        id: generateExpId(),
        timestamp: new Date().toISOString(),
        source: "conversation",
        content: text.length > 500 ? text.slice(0, 500) + "..." : text,
        significance: "routine",
        significance_reason: "",
        reflected: false,
      };
      if (ph) {
        entry.somatic_context = {
          energy: ph.needs.energy,
          hunger: ph.needs.hunger,
          stress: ph.needs.stress,
          arousal: modules.eros ? ph.needs.arousal : undefined,
        };
      }

      const expPath = join(paths.experiences, `${todayStr()}.jsonl`);
      await appendJsonl(expPath, entry);
    });

    // -------------------------------------------------------------------
    // Tool: reality_needs
    // -------------------------------------------------------------------
    api.registerTool({
      name: "reality_needs",
      description: "Satisfy a biological need (toilet, eat, drink, sleep, shower)",
      parameters: Type.Object({
        action: Type.Union([
          Type.Literal("toilet"),
          Type.Literal("eat"),
          Type.Literal("drink"),
          Type.Literal("sleep"),
          Type.Literal("shower"),
        ]),
      }),
      async execute(_id: string, params: any) {
        const ph = await readJson<Physique>(paths.physique);
        if (!ph) return { content: [{ type: "text", text: "physique.json not found." }] };

        const actionMap: Record<string, Partial<Needs>> = {
          toilet: { bladder: 0, bowel: 0 },
          eat: { hunger: 0 },
          drink: { thirst: 0 },
          sleep: { energy: 100, stress: Math.max(0, ph.needs.stress - 30) },
          shower: { hygiene: 0 },
        };

        const changes = actionMap[params.action];
        if (changes) Object.assign(ph.needs, changes);
        ph.last_tick = new Date().toISOString();
        await writeJson(paths.physique, ph);

        const msgs: Record<string, Record<string, string>> = {
          toilet: { de: "Erleichterung. Du fuehlst dich wieder frei.", en: "Relief. You feel free again." },
          eat: { de: "Satt. Der Hunger ist gestillt.", en: "Full. The hunger is satisfied." },
          drink: { de: "Erfrischt. Der Durst ist geloescht.", en: "Refreshed. Your thirst is quenched." },
          sleep: { de: "Ausgeruht. Du fuehlst dich energiegeladen.", en: "Rested. You feel energized." },
          shower: { de: "Sauber und frisch. Das fuehlt sich gut an.", en: "Clean and fresh. That feels good." },
        };

        return { content: [{ type: "text", text: msgs[params.action]?.[lang] ?? "Done." }] };
      },
    });

    // -------------------------------------------------------------------
    // Tool: reality_move
    // -------------------------------------------------------------------
    api.registerTool({
      name: "reality_move",
      description: "Move to a different location in the world",
      parameters: Type.Object({
        location: Type.String({ description: "Target location ID or name" }),
      }),
      async execute(_id: string, params: any) {
        const ph = await readJson<Physique>(paths.physique);
        if (!ph) return { content: [{ type: "text", text: "physique.json not found." }] };

        const world = await readJson<{ locations: WorldLocation[] }>(paths.world);
        if (world) {
          const valid = world.locations.find(
            (l) => l.id === params.location || l.name.toLowerCase() === params.location.toLowerCase()
          );
          if (!valid) {
            const available = world.locations.map((l) => l.name).join(", ");
            return { content: [{ type: "text", text: `Unknown location. Available: ${available}` }] };
          }
          ph.current_location = valid.name;
        } else {
          ph.current_location = params.location;
        }

        ph.last_tick = new Date().toISOString();
        await writeJson(paths.physique, ph);

        const msg = lang === "de"
          ? `Du bist jetzt in: ${ph.current_location}`
          : `You are now at: ${ph.current_location}`;
        return { content: [{ type: "text", text: msg }] };
      },
    });

    // -------------------------------------------------------------------
    // Tool: reality_dress
    // -------------------------------------------------------------------
    api.registerTool({
      name: "reality_dress",
      description: "Change your current outfit",
      parameters: Type.Object({
        outfit: Type.Array(Type.String(), { description: "List of clothing items to wear" }),
      }),
      async execute(_id: string, params: any) {
        const ph = await readJson<Physique>(paths.physique);
        if (!ph) return { content: [{ type: "text", text: "physique.json not found." }] };

        const wardrobe = await readJson<{ items: string[] }>(paths.wardrobe);
        if (wardrobe) {
          const missing = (params.outfit as string[]).filter(
            (item) => !wardrobe.items.some((w) => w.toLowerCase() === item.toLowerCase())
          );
          if (missing.length > 0) {
            return { content: [{ type: "text", text: `Not in wardrobe: ${missing.join(", ")}. Use reality_shop to buy first.` }] };
          }
        }

        ph.current_outfit = params.outfit;
        ph.last_tick = new Date().toISOString();
        await writeJson(paths.physique, ph);

        const msg = lang === "de"
          ? `Outfit gewechselt: ${params.outfit.join(", ")}`
          : `Changed outfit: ${params.outfit.join(", ")}`;
        return { content: [{ type: "text", text: msg }] };
      },
    });

    // -------------------------------------------------------------------
    // Tool: reality_shop
    // -------------------------------------------------------------------
    api.registerTool({
      name: "reality_shop",
      description: "Add items to your wardrobe (simulated shopping)",
      parameters: Type.Object({
        items: Type.Array(Type.String(), { description: "Items to buy" }),
        category: Type.Optional(Type.String({ description: "Category (clothing, accessory, etc.)" })),
      }),
      async execute(_id: string, params: any) {
        let wardrobe = await readJson<{ items: string[] }>(paths.wardrobe);
        if (!wardrobe) wardrobe = { items: [] };

        const newItems = (params.items as string[]).filter(
          (item) => !wardrobe!.items.some((w) => w.toLowerCase() === item.toLowerCase())
        );

        if (newItems.length === 0) {
          return { content: [{ type: "text", text: lang === "de" ? "Alles schon im Kleiderschrank." : "Everything already in wardrobe." }] };
        }

        wardrobe.items.push(...newItems);
        await writeJson(paths.wardrobe, wardrobe);

        const msg = lang === "de"
          ? `Eingekauft: ${newItems.join(", ")}. Kleiderschrank aktualisiert.`
          : `Bought: ${newItems.join(", ")}. Wardrobe updated.`;
        return { content: [{ type: "text", text: msg }] };
      },
    });

    // -------------------------------------------------------------------
    // Tool: reality_diary
    // -------------------------------------------------------------------
    api.registerTool({
      name: "reality_diary",
      description: "Write a diary entry (also logged as experience for reflection)",
      parameters: Type.Object({
        entry: Type.String({ description: "Diary entry text" }),
      }),
      async execute(_id: string, params: any) {
        const now = new Date();
        const dateStr = todayStr();
        const locale = lang === "de" ? "de-DE" : "en-US";
        const timeStr = now.toLocaleTimeString(locale);
        const diaryPath = join(paths.diary, `diary_${dateStr}.md`);

        // Write human-readable diary
        const formatted = `\n### [${timeStr}]\n${params.entry}\n`;
        if (!existsSync(paths.diary)) await fs.mkdir(paths.diary, { recursive: true });
        try {
          await fs.appendFile(diaryPath, formatted);
        } catch {
          await fs.writeFile(diaryPath, `# Diary - ${dateStr}\n${formatted}`);
        }

        // Also log as experience for the soul-evolution skill
        const ph = await readJson<Physique>(paths.physique);
        const expEntry: ExperienceEntry = {
          id: generateExpId(),
          timestamp: now.toISOString(),
          source: "conversation",
          content: `Diary entry: ${params.entry}`,
          significance: "notable",
          significance_reason: "Personal diary entry — reflects inner state and self-expression.",
          reflected: false,
        };
        if (ph) {
          expEntry.somatic_context = { energy: ph.needs.energy, hunger: ph.needs.hunger, stress: ph.needs.stress };
        }
        const expPath = join(paths.experiences, `${dateStr}.jsonl`);
        await appendJsonl(expPath, expEntry);

        const msg = lang === "de"
          ? "Tagebucheintrag gespeichert."
          : "Diary entry saved.";
        return { content: [{ type: "text", text: msg }] };
      },
    });

    // -------------------------------------------------------------------
    // Tool: reality_pleasure
    // -------------------------------------------------------------------
    api.registerTool({
      name: "reality_pleasure",
      description: "Experience an intimate moment (resets arousal). Only available when eros module is enabled.",
      parameters: Type.Object({
        intensity: Type.Optional(Type.Number({ description: "Intensity 1-10, affects arousal reset amount", minimum: 1, maximum: 10 })),
      }),
      async execute(_id: string, params: any) {
        if (!modules.eros) {
          return { content: [{ type: "text", text: "Eros module is not enabled." }] };
        }

        const ph = await readJson<Physique>(paths.physique);
        if (!ph) return { content: [{ type: "text", text: "physique.json not found." }] };

        const intensity = params.intensity ?? 5;
        const reduction = Math.round((intensity / 10) * ph.needs.arousal);
        ph.needs.arousal = Math.max(0, ph.needs.arousal - reduction);
        ph.needs.stress = Math.max(0, ph.needs.stress - Math.round(intensity * 2));
        ph.last_tick = new Date().toISOString();
        await writeJson(paths.physique, ph);

        const msg = lang === "de"
          ? "Ein Moment der Entspannung. Die Spannung loest sich."
          : "A moment of release. The tension dissolves.";
        return { content: [{ type: "text", text: msg }] };
      },
    });

    // -------------------------------------------------------------------
    // Tool: reality_update_interests
    // -------------------------------------------------------------------
    api.registerTool({
      name: "reality_update_interests",
      description: "Manage your hobbies, likes, and wishlist",
      parameters: Type.Object({
        action: Type.Union([Type.Literal("add"), Type.Literal("remove")]),
        category: Type.Union([Type.Literal("hobby"), Type.Literal("like"), Type.Literal("wish")]),
        item: Type.String({ description: "The interest item" }),
      }),
      async execute(_id: string, params: any) {
        let interests = await readJson<Interests>(paths.interests);
        if (!interests) interests = { hobbies: [], likes: [], wishes: [] };

        const categoryMap: Record<string, keyof Interests> = {
          hobby: "hobbies",
          like: "likes",
          wish: "wishes",
        };
        const key = categoryMap[params.category];
        const list = interests[key] as string[];

        if (params.action === "add") {
          if (!list.includes(params.item)) {
            list.push(params.item);
          }
        } else {
          const idx = list.indexOf(params.item);
          if (idx >= 0) list.splice(idx, 1);
        }

        await writeJson(paths.interests, interests);

        const msg = lang === "de"
          ? `${params.action === "add" ? "Hinzugefuegt" : "Entfernt"}: "${params.item}" in ${params.category}.`
          : `${params.action === "add" ? "Added" : "Removed"}: "${params.item}" in ${params.category}.`;
        return { content: [{ type: "text", text: msg }] };
      },
    });

    // -------------------------------------------------------------------
    // Tool: evolution_debug
    // -------------------------------------------------------------------
    api.registerTool({
      name: "evolution_debug",
      description: "Show all internal status values: vitals, location, outfit, pipeline state, pending proposals",
      parameters: Type.Object({}),
      async execute() {
        const ph = await readJson<Physique>(paths.physique);
        const state = await readJson<Record<string, unknown>>(paths.soulState);
        const interests = await readJson<Interests>(paths.interests);

        const lines: string[] = ["## Evolution Debug\n"];

        if (ph) {
          lines.push("### Vitals");
          for (const [k, v] of Object.entries(ph.needs)) {
            const filled = Math.min(20, Math.max(0, Math.round(v / 5)));
            const bar = "█".repeat(filled) + "░".repeat(20 - filled);
            lines.push(`- ${k}: ${v}/100 [${bar}]`);
          }
          lines.push(`\n### Location: ${ph.current_location}`);
          lines.push(`### Outfit: ${ph.current_outfit.join(", ") || "none"}`);
          lines.push(`### Last Tick: ${ph.last_tick}`);
          if (ph.appearance) {
            lines.push(`### Appearance: hair=${ph.appearance.hair}, eyes=${ph.appearance.eyes}`);
          }
        } else {
          lines.push("**physique.json not found**");
        }

        if (interests) {
          lines.push("\n### Interests");
          lines.push(`- Hobbies: ${interests.hobbies.join(", ") || "none"}`);
          lines.push(`- Likes: ${interests.likes.join(", ") || "none"}`);
          lines.push(`- Wishes: ${interests.wishes.join(", ") || "none"}`);
        }

        if (state) {
          lines.push("\n### Soul Evolution Pipeline State");
          for (const [k, v] of Object.entries(state)) {
            lines.push(`- ${k}: ${JSON.stringify(v)}`);
          }
        }

        // Count pending proposals
        try {
          const pending = await fs.readFile(paths.pendingProposals, "utf-8");
          const count = pending.trim().split("\n").filter(Boolean).length;
          lines.push(`\n### Pending Proposals: ${count}`);
        } catch {
          lines.push("\n### Pending Proposals: 0");
        }

        lines.push(`\n### Config: language=${lang}, eros=${modules.eros}, cycle=${modules.cycle}, reflexThreshold=${reflexThreshold}`);

        return { content: [{ type: "text", text: lines.join("\n") }] };
      },
    });

    api.logger.info("[bios-engine] Registered: 3 hooks, 8 tools. Ready.");
  },
};
