import { FIGURE_GUIDANCE, MEDIUM_GUIDES, MEDIUM_PARAMS, paintingMaterials, type Master, type Medium, type Paper, type StylePersona } from "@vanbot/shared";

/**
 * The artist's setup in a popup: what the painter is told about the artist,
 * and the medium and paper it will paint with under the current choices.
 */
export function showArtistInfo(
  dialog: HTMLDialogElement,
  style: StylePersona,
  chosen: { medium?: Medium; paper?: Paper; serverPaper?: Paper },
) {
  const m = paintingMaterials(style, chosen.medium);
  const paper = chosen.paper ?? chosen.serverPaper ?? m.paper;
  const body = dialog.querySelector<HTMLElement>(".artist-info-body")!;
  body.replaceChildren();

  dialog.querySelector(".artist-info-title")!.textContent = style.name;
  body.append(el("p", "hint", style.description));

  const ownMedium = [style.defaultMedium, style.own?.texture !== undefined ? `texture ${style.own.texture}` : "", style.own?.paper ? `${style.own.paper} paper` : ""]
    .filter(Boolean)
    .join(", ");
  const facts = el("dl", "artist-facts");
  fact(facts, "Own medium", ownMedium);
  fact(facts, "Painting now", `${m.medium}${m.texture !== undefined ? ` (texture ${m.texture})` : ""} on ${paper} paper${m.own ? "" : " (medium chosen by you)"}`);
  fact(facts, "Figures", style.figures ?? "no specific guidance");
  body.append(facts);

  // Only what the painter is told for this artist and medium.
  section(body, "Vision", style.vision.trim() || "No particular style: a balanced, well-composed picture.");
  if (m.own && style.own?.notes) section(body, `In ${m.medium}`, style.own.notes);
  const look = MEDIUM_PARAMS[m.medium].description;
  details(body, `Medium guide: ${m.medium}`, `${look[0].toUpperCase()}${look.slice(1)}.\n${MEDIUM_GUIDES[m.medium].guidance}`);
  if (style.figures) details(body, `People and animals: ${style.figures}`, FIGURE_GUIDANCE[style.figures]);

  dialog.showModal();
}

/** A master's setup in the same popup: its brushes, tones and steps. */
export function showMasterInfo(dialog: HTMLDialogElement, master: Master) {
  const body = dialog.querySelector<HTMLElement>(".artist-info-body")!;
  body.replaceChildren();
  dialog.querySelector(".artist-info-title")!.textContent = `Master ${master.name}`;
  body.append(el("p", "hint", `${master.description}. You name only the subject; the master decides everything else and paints one sheet per subject.`));

  const facts = el("dl", "artist-facts");
  fact(facts, "Medium", `${master.medium} on ${master.paper} paper (${master.background})`);
  fact(facts, "Steps", master.phases.map((p) => p.name).join(" → "));
  fact(facts, "Strokes", `${master.strokesPerSheet[0]}–${master.strokesPerSheet[1]} per sheet`);
  body.append(facts);

  body.append(el("h3", undefined, "Brushes"));
  const brushes = el("ul");
  for (const b of master.brushes) brushes.append(el("li", undefined, `${b.name}: ${b.use}.`));
  body.append(brushes);

  body.append(el("h3", undefined, "Inks"));
  const tones = el("ul", "master-tones");
  for (const t of master.tones) {
    const li = el("li");
    const swatch = el("span", "swatch");
    swatch.style.background = t.color;
    swatch.style.opacity = String(Math.max(0.25, t.opacity));
    li.append(swatch, `${t.name}: ${t.use}.`);
    tones.append(li);
  }
  body.append(tones);

  section(body, "Vision", master.vision);
  details(body, "Technique", master.technique);
  details(body, "Steps", master.phases.map((p, i) => `${i + 1}. ${p.text}`).join("\n"));
  dialog.showModal();
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function fact(dl: HTMLElement, term: string, value: string) {
  dl.append(el("dt", undefined, term), el("dd", undefined, value));
}

function section(parent: HTMLElement, title: string, text: string) {
  parent.append(el("h3", undefined, title), renderGuidance(text));
}

function details(parent: HTMLElement, title: string, text: string) {
  const d = el("details");
  d.append(el("summary", undefined, title), renderGuidance(text));
  parent.append(d);
}

/** Guidance text: plain lines become paragraphs, "- " lines a list; `code` spans kept. */
function renderGuidance(text: string): HTMLElement {
  const out = el("div", "guidance");
  let list: HTMLUListElement | null = null;
  for (const raw of text.trim().split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("- ")) {
      list ??= out.appendChild(el("ul"));
      list.append(inline(el("li"), line.slice(2)));
    } else {
      list = null;
      out.append(inline(el("p"), line));
    }
  }
  return out;
}

function inline<T extends HTMLElement>(e: T, text: string): T {
  text.split("`").forEach((part, i) => {
    if (part) e.append(i % 2 ? el("code", undefined, part) : document.createTextNode(part));
  });
  return e;
}
