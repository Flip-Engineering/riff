// Preserve drafts and listening state across the Rill -> Riff rename.
try {
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith("rill.") && localStorage.getItem("riff." + key.slice(5)) === null)
      localStorage.setItem("riff." + key.slice(5), localStorage.getItem(key));
  }
} catch {}
"use strict";

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const esc = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const icons = {
  play: '<path d="m8 5 12 7-12 7Z"/>',
  pause: '<path d="M6 5h4v14H6zM14 5h4v14h-4z"/>',
  heart:
    '<path d="M20.8 4.8a5.4 5.4 0 0 0-7.6 0L12 6l-1.2-1.2a5.4 5.4 0 0 0-7.6 7.6L12 21l8.8-8.6a5.4 5.4 0 0 0 0-7.6Z"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10v.1"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  up: '<path d="m6 15 6-6 6 6"/>',
  expand: '<path d="M9 3H3v6m12-6h6v6M3 15v6h6m12-6v6h-6"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  volume:
    '<path d="m11 5-6 4H2v6h3l6 4ZM15 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/>',
  wave: '<path d="M2 12h2l2-7 4 14 4-14 4 14 2-7h2"/>',
  spark:
    '<path d="m12 3 2.6 6.4L21 12l-6.4 2.6L12 21l-2.6-6.4L3 12l6.4-2.6ZM20 2v4m-2-2h4"/>',
  branch:
    '<path d="M6 3v12a4 4 0 0 0 4 4h8M6 8h6a4 4 0 0 0 4-4V3m-2 13 4 3-4 3"/>',
  document: '<path d="M14 2H5v20h14V7Zm0 0v6h5M8 12h8m-8 4h6"/>',
  image:
    '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8" cy="8" r="1.5"/><path d="m3 17 6-6 4 4 3-3 5 5"/>',
};
function icon(name) {
  return `<svg class="icon icon-${name}" viewBox="0 0 24 24" aria-hidden="true">${icons[name] || icons.wave}</svg>`;
}
$$("[data-icon]").forEach((el) =>
  el.replaceWith(fragment(icon(el.dataset.icon))),
);
function fragment(html) {
  const template = document.createElement("template");
  template.innerHTML = html;
  return template.content;
}
function hash(text) {
  let value = 2166136261;
  for (const c of String(text)) {
    value ^= c.charCodeAt(0);
    value = Math.imul(value, 16777619);
  }
  return value >>> 0;
}
const formatTime = (seconds) => {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
const formatDuration = (seconds) =>
  formatTime(Math.round(Number(seconds) || 0));
const formatDate = (timestamp) =>
  new Date(timestamp * 1000).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
const audio = $("#audio");
audio.volume = 0.8;
let state = {
  tracks: [],
  jobs: [],
  presets: [],
  live: null,
  engine: { ready: false },
};
let selected = null,
  detailTrack = null,
  filter = "all",
  toastTimer,
  pollTimer,
  savedTracksSignature = "",
  savedPresetsSignature = "",
  busySubmit = false,
  connected = false,
  firstLoad = true;
let latestTrackIds = new Set();
let refreshRequest = 0, appliedRefreshRequest = 0;
let draftOrigin = {};

function renderReviews() {
  window.RiffReview?.render(selected, state);
}

function notify(message) {
  clearTimeout(toastTimer);
  $("#toast").textContent = message;
  $("#toast").hidden = false;
  toastTimer = setTimeout(() => ($("#toast").hidden = true), 4500);
}
function errorMessage(id, message = "") {
  $(id).textContent = message;
  $(id).hidden = !message;
}
async function api(path, method = "GET", data, fetchOptions = {}) {
  const options = { ...fetchOptions, method, headers: { ...fetchOptions.headers, "X-Riff-Request": "1" } };
  if (data !== undefined) {
    options.headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(data);
  }
  const response = await fetch(path, options);
  const result = await response.json();
  if (!response.ok)
    throw new Error(
      result.error || "The studio could not complete this action.",
    );
  return result;
}
// Every queued take goes through the same server operation as an agent's, with an idempotency key.
// A response lost on the way back (the request threw before any answer) keeps its key, so asking
// again for the same recipe returns the take already queued instead of queueing a second one.
const unansweredKeys = new Map();
// getRandomValues, unlike randomUUID, also exists on pages served over plain http from another device.
const submissionKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
async function queueTake(path, recipe) {
  const request = path + JSON.stringify(recipe);
  const key = unansweredKeys.get(request) || submissionKey();
  try {
    const job = await api(path, "POST", recipe, { headers: { "Idempotency-Key": key } });
    unansweredKeys.delete(request);
    return job;
  } catch (error) {
    if (error instanceof TypeError) unansweredKeys.set(request, key);
    else unansweredKeys.delete(request);
    throw error;
  }
}
function showView(view, scroll = true) {
  const library = view === "library";
  $("#studio-view").hidden = library;
  $("#library-view").hidden = !library;
  $$(".main-nav [data-view]").forEach((el) => {
    const active = el.dataset.view === view;
    el.classList.toggle("active", active);
    if (active) el.setAttribute("aria-current", "page");
    else el.removeAttribute("aria-current");
  });
  history.replaceState(null, "", `#${library ? "library" : "studio"}`);
  if (scroll) window.scrollTo({ top: 0, behavior: "instant" });
  if (library) renderLibrary();
  updateMiniPlayer();
  synchronizeSoundField();
}
document.addEventListener("click", (event) => {
  const view = event.target.closest("[data-view]");
  if (view) showView(view.dataset.view);
  const close = event.target.closest("[data-close]");
  if (close) $(`#${close.dataset.close}`).close();
});
$(".brand").addEventListener("click", (event) => {
  event.preventDefault();
  showView("studio");
});
window.addEventListener("hashchange", () =>
  showView(location.hash === "#library" ? "library" : "studio"),
);
$$("dialog").forEach((dialog) =>
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) {
      const r = dialog.getBoundingClientRect();
      if (
        event.clientX < r.left ||
        event.clientX > r.right ||
        event.clientY < r.top ||
        event.clientY > r.bottom
      )
        dialog.close();
    }
  }),
);
$("#about-open").addEventListener("click", () =>
  $("#about-dialog").showModal(),
);
$("#footer-about").addEventListener("click", () =>
  $("#about-dialog").showModal(),
);

let draftRefinement = {};
let draftScoreSource = "", draftScoreText = "";
function formRecipe() {
  if (draftScoreSource && ($("#abc").value !== draftScoreText || $("#planning").value === "off"))
    draftScoreSource = "";
  const recipe = {
    ...draftOrigin,
    render_mode: $("#render-mode").value,
    title: $("#title").value.trim(),
    lyrics: ["free", "instrumental"].includes(creationMode())
      ? ""
      : $("#lyrics").value,
    lyrics_draft: $("#lyrics").value,
    style: $("#style").value,
    max_seconds: Number($("#duration").value),
    steps: Number($("#custom-steps").value),
    solver: $("#solver").value,
    cot: $("#planning").value,
    seed: $("#seed").value.trim(),
    score_source: draftScoreSource,
    abc: $("#planning").value === "off" || draftScoreSource ? "" : $("#abc").value,
    abc_draft: $("#abc").value,
    refinement: { ...draftRefinement },
    mode: $("[name=creation-mode]:checked").value,
    lyrics_source: draftLyricsSource,
    brief: $("#creative-brief").value,
    idea_engine: $("#idea-engine").value,
    writer_tokens: Number($("#writer-tokens").value),
    cfg_scale: Number($("#guidance").value),
    temperature: Number($("#temperature").value),
    theme: $("#idea-theme").value,
    energy: compassUsed ? Number($("#energy").value) / 100 : null,
    texture: compassUsed ? Number($("#texture").value) / 100 : null,
    hold_words: $("#hold-words").getAttribute("aria-pressed") === "true",
    hold_sound: $("#hold-sound").getAttribute("aria-pressed") === "true",
  };
  const withAdapters = window.RiffLoRAs?.recipe(recipe) || recipe;
  return window.RiffAcoustics?.recipe(withAdapters) || withAdapters;
}
function updateForm() {
  updateExploration();
  $("#local-writer-limit").hidden = $("#idea-engine").value !== "ai";
  $("#cloud-writer-hint").hidden = $("#idea-engine").value !== "openrouter";
  $("#performance-context").hidden = !draftOrigin.performance_source || window.RiffAcoustics?.attached();
  $("#performance-caption").textContent = draftOrigin.performance_source
    ? `Performance from ${[...state.tracks, ...state.jobs].find((item) => item.id === draftOrigin.performance_source)?.title || "a saved take"}` : "";
  $("#duration").readOnly = !!draftOrigin.performance_source;
  const lines = $("#lyrics")
    .value.split("\n")
    .filter((line) => line.trim() && !/^\[.*\]$/.test(line.trim())).length;
  $("#line-count").textContent = `${lines} ${lines === 1 ? "line" : "lines"}`;
  $("#generate-length").textContent = formatTime($("#duration").value);
  $("#abc-field").hidden = $("#planning").value === "off";
  const quality = Number($("#custom-steps").value);
  $$("[name=quality]").forEach(
    (input) => (input.checked = Number(input.value) === quality),
  );
  $("#quality-hint").textContent =
    ({
      8: "A quick first listen.",
      16: "A little more time to shape the details.",
      32: "More time to shape the performance.",
    }[quality] || `${quality} solver steps.`);
  const rendersAudio = ["music", "sound"].includes($("#render-mode").value);
  $(".quality-control").hidden = !rendersAudio;
  $("#quality-hint").hidden = !rendersAudio;
  $("#solver-control").hidden = !rendersAudio;
  $("#solver-hint").textContent = $("#solver").value === "ab2"
    ? `${quality + 1} model passes per synthesis block. Reuses earlier estimates to render faster; acoustic detail can differ.`
    : `${quality * 2} model passes per synthesis block. YuE2’s original synthesis method.`;
  $$(".preset-chip").forEach((button) => {
    const preset = state.presets.find((p) => p.id === button.dataset.preset);
    button.classList.toggle("active", preset?.style === $("#style").value);
    button.setAttribute(
      "aria-pressed",
      String(preset?.style === $("#style").value),
    );
  });
  window.RiffScore?.syncDraft();
}
function saveDraft() {
  updateForm();
  try {
    localStorage.setItem("riff.draft", JSON.stringify(formRecipe()));
    $("#draft-status").textContent = "Draft saved";
  } catch {
    $("#draft-status").textContent = "Draft in this tab";
  }
}
let expandedField = null;
function updateWritingCount() {
  const words = $("#writing-pad")
    .value.trim()
    .split(/\s+/)
    .filter(Boolean).length;
  $("#writing-count").textContent =
    `${words} ${words === 1 ? "word" : "words"}`;
}
for (const button of $$("[data-expand]")) {
  button.addEventListener("click", () => {
    expandedField = $(`#${button.dataset.expand}`);
    $("#writing-heading").textContent =
      button.dataset.expand === "lyrics"
        ? "The lyric sheet"
        : "The musical direction";
    $("#writing-song").textContent = $("#title").value || "A song taking shape";
    $("#writing-pad").value = expandedField.value;
    $("#writing-status").textContent = $("#draft-status").textContent;
    updateWritingCount();
    $("#writing-dialog").showModal();
    $("#writing-pad").focus();
  });
}
$("#writing-pad").addEventListener("input", () => {
  if (!expandedField) return;
  expandedField.value = $("#writing-pad").value;
  expandedField.dispatchEvent(new Event("input", { bubbles: true }));
  $("#writing-status").textContent = $("#draft-status").textContent;
  updateWritingCount();
});
function listeningLink(id) {
  const url = new URL(location.href);
  url.searchParams.set("recording", id);
  url.hash = "studio";
  return url.href;
}
let revisionUndo = null;
function openRecipe(recipe, variation = false) {
  revisionUndo = formRecipe();
  fillRecipe(recipe, variation);
  saveDraft();
  showView("studio");
  $("#revision-undo").hidden = false;
}
$("#revision-undo").addEventListener("click", () => {
  if (!revisionUndo) return;
  fillRecipe(revisionUndo);
  revisionUndo = null;
  saveDraft();
  $("#revision-undo").hidden = true;
  notify("Your previous draft is back.");
});
function fillRecipe(recipe, variation = false) {
  recipe = window.RiffAcoustics?.adapt(recipe) || recipe;
  window.RiffAcoustics?.reset();
  draftOrigin = {};
  for (const name of ["parent_track_id", "review_id", "performance_source", "writer_model", "writer_summary"]) {
    if (recipe[name]) draftOrigin[name] = recipe[name];
  }
  const mode = ["free", "instrumental", "lyrics", "surprise"].includes(
    recipe.mode,
  )
    ? recipe.mode
    : "lyrics";
  $(`[name=creation-mode][value="${mode}"]`).checked = true;
  draftLyricsSource = recipe.lyrics_source || "provided";
  $("#creative-brief").value = recipe.brief || "";
  $("#idea-engine").value = ["phrases", "openrouter"].includes(recipe.idea_engine) ? recipe.idea_engine : "ai";
  $("#writer-tokens").value = recipe.writer_tokens || 768;
  $("#custom-steps").value = recipe.steps || 8;
  $("#solver").value = recipe.solver || "midpoint";
  $("#render-mode").value = recipe.render_mode || "music";
  $("#guidance").value = recipe.cfg_scale ?? 1;
  $("#temperature").value = recipe.temperature ?? 1;
  $("#idea-theme").value = [
    "anywhere",
    "water",
    "city",
    "elsewhere",
    "wonder",
    "weather",
    "return",
  ].includes(recipe.theme)
    ? recipe.theme
    : "anywhere";
  compassUsed = recipe.energy != null || recipe.texture != null;
  $("#energy").value = (recipe.energy ?? 0.4) * 100;
  $("#texture").value = (recipe.texture ?? 0.5) * 100;
  $("#hold-words").setAttribute("aria-pressed", String(!!recipe.hold_words));
  $("#hold-sound").setAttribute("aria-pressed", String(!!recipe.hold_sound));
  $("#title").value = variation
    ? `${recipe.title || "Untitled recording"} — variation`
    : recipe.title || "";
  $("#lyrics").value = recipe.lyrics_draft ?? recipe.lyrics ?? "";
  $("#style").value = recipe.style || "";
  $("#duration").value = recipe.max_seconds || 30;
  $("#planning").value = recipe.cot || "off";
  $("#seed").value = variation ? "" : recipe.seed ?? "";
  draftScoreSource = recipe.score_source || "";
  $("#abc").value = draftScoreSource
    ? recipe.abc_draft ?? recipe.symbolic_plan?.abc ?? recipe.abc ?? ""
    : recipe.cot === "off" ? recipe.abc_draft ?? recipe.abc ?? "" : recipe.abc ?? "";
  draftScoreText = $("#abc").value;
  draftRefinement = { ...(recipe.refinement || {}) };
  window.RiffControls?.fill(draftRefinement);
  window.RiffLoRAs?.fill(recipe);
  window.RiffAcoustics?.fill(recipe, formRecipe());

  updateForm();
}
$("#generation-form").addEventListener("input", (event) => {
  if (event.target.name === "quality")
    $("#custom-steps").value = event.target.value;
  saveDraft();
});
$("#generation-form").addEventListener("change", saveDraft);
$("#render-mode").addEventListener("change", () => {
  if ($("#render-mode").value === "plan" && $("#planning").value === "off") $("#planning").value = "full";
  if ($("#render-mode").value === "plan") delete draftOrigin.performance_source;
  saveDraft(); renderQueue();
});
$("#planning").addEventListener("change", () => {
  if ($("#planning").value === "off" && $("#render-mode").value === "plan") $("#render-mode").value = "music";
  saveDraft(); renderQueue();
});
$("#fresh-performance").addEventListener("click", () => {
  delete draftOrigin.performance_source;
  saveDraft(); $("#style").focus();
});
$$("[data-section]").forEach((button) =>
  button.addEventListener("click", () => {
    const input = $("#lyrics"),
      start = input.selectionStart,
      end = input.selectionEnd;
    const prefix = input.value.slice(0, start),
      suffix = input.value.slice(end);
    const insert = `${prefix && !prefix.endsWith("\n\n") ? "\n\n" : ""}[${button.dataset.section}]\n`;
    input.value = prefix + insert + suffix;
    input.focus();
    input.setSelectionRange(start + insert.length, start + insert.length);
    saveDraft();
  }),
);

function renderPresets() {
  $("#presets").innerHTML = state.presets
    .map(
      (p) =>
        `<button type="button" class="preset-chip" data-preset="${esc(p.id)}" aria-pressed="false"><i aria-hidden="true"></i>${esc(p.name)}</button>`,
    )
    .join("");
  $$(".preset-chip").forEach((button) => {
    const preset = state.presets.find((p) => p.id === button.dataset.preset);
    $("i", button).style.backgroundColor = preset.color;
    button.addEventListener("click", () => {
      $("#style").value = styleForMode(preset.style);
      saveDraft();
    });
  });
  updateForm();
}
$("#save-sound").addEventListener("click", () => {
  if (!$("#style").value.trim()) {
    notify("Describe a sound first, then save it.");
    $("#style").focus();
    return;
  }
  $("#preset-name").value = "";
  errorMessage("#preset-error");
  $("#preset-dialog").showModal();
});
$("#preset-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = $("button[type=submit]", $("#preset-form"));
  button.disabled = true;
  try {
    const preset = await api("/api/presets", "POST", {
      name: $("#preset-name").value,
      style: $("#style").value,
    });
    // The sound is already accepted. Discard refreshes that started before it,
    // then show it without waiting for the background state refresh.
    appliedRefreshRequest = ++refreshRequest;
    state.presets = [
      ...state.presets.filter((item) => item.id !== preset.id),
      preset,
    ];
    renderPresets();
    $("#preset-dialog").close();
    notify("Sound saved for another day.");
    refresh().catch(() => {
      connected = false;
      renderQueue();
    });
  } catch (error) {
    errorMessage("#preset-error", error.message);
  } finally {
    button.disabled = false;
  }
});

const lyricsPanel = $("#lyrics-panel"),
  lyricsToggle = $("#lyrics-toggle"),
  lyricsText = $("#lyrics-text"),
  lyricsNote = $("#lyrics-note");
function lyricsPreference() {
  try {
    return localStorage.getItem("riff.lyrics.open") === "true";
  } catch {
    return false;
  }
}
function applyLyricsPanel(open) {
  lyricsPanel.hidden = !open;
  lyricsToggle.setAttribute("aria-expanded", String(open));
  lyricsToggle.setAttribute("aria-label", open ? "Hide lyrics" : "Show lyrics");
}
function renderLyrics() {
  lyricsToggle.disabled = !selected;
  lyricsText.hidden = true;
  lyricsText.textContent = "";
  lyricsNote.hidden = true;
  lyricsNote.textContent = "";
  if (!selected) {
    applyLyricsPanel(false);
    return;
  }
  const record = selected.lyrics || { state: "missing", text: "" };
  if (record.state === "recorded") {
    lyricsText.textContent = record.text;
    lyricsText.hidden = false;
  } else {
    lyricsNote.textContent =
      record.state === "instrumental"
        ? "Instrumental"
        : "Lyrics weren't retained for this recording";
    lyricsNote.hidden = false;
  }
  applyLyricsPanel(lyricsPreference());
}
lyricsToggle.addEventListener("click", () => {
  if (!selected) return;
  const open = lyricsPanel.hidden;
  applyLyricsPanel(open);
  try {
    localStorage.setItem("riff.lyrics.open", String(open));
  } catch {}
});
function renderPlayerInfo() {
  $("#score-open-player").hidden = !(selected?.recipe?.symbolic_plan?.artifact_id || selected?.recipe?.symbolic_plan?.abc || selected?.recipe?.abc);
  const has = !!selected;
  $("#refine-performance").hidden = !selected?.recipe?.performance;
  $("#playing-title").textContent = selected?.title || "Room for a first take";
  $("#playing-style").textContent = selected
    ? selected.recipe.style || "Original recording"
    : "Generate a take to start listening.";
  $("#playing-style").title = selected?.recipe.style || "";
  $("#take-tag").textContent = selected
    ? `${formatDuration(selected.audio.duration)} / stereo`
    : "Your collection";
  for (const id of [
    "#play",
    "#seek",
    "#player-favorite",
    "#variation",
    "#track-details",
    "#download-video",
  ])
    $(id).disabled = !has;
  $("#player-favorite").setAttribute(
    "aria-pressed",
    String(!!selected?.favorite),
  );
  $("#player-favorite").setAttribute(
    "aria-label",
    selected?.favorite
      ? "Remove recording from favorites"
      : "Favorite this recording",
  );
  $("#download").setAttribute("aria-disabled", String(!has));
  if (has) $("#download").href = `/api/tracks/${selected.id}/audio?download=1`;
  else $("#download").removeAttribute("href");
  renderLyrics();
  renderReviews();
  window.RiffCompare?.render();
}
function renderWaveform() {
  const peaks = selected?.audio.waveform || Array(160).fill(0.05),
    maximum = Math.max(...peaks, 0.01);
  const bars = peaks
    .map((peak, index) => {
      const h = Math.max(2, (peak / maximum) * 44);
      return `<rect x="${(index * 640) / peaks.length}" y="${(54 - h) / 2}" width="${Math.max(1, 640 / peaks.length - 1.5)}" height="${h}" rx=".6"/>`;
    })
    .join("");
  $("#waveform").innerHTML =
    `<defs><clipPath id="played-clip"><rect id="played-width" width="0" height="54"/></clipPath></defs><g fill="#cbd4e3">${bars}</g><g fill="#5b75b6" clip-path="url(#played-clip)">${bars}</g>`;
  updatePlayback();
}
let selectionRequest = 0;
async function selectTrack(id, autoplay = false) {
  const request = ++selectionRequest;
  try {
    if (selected?.id !== id) {
      const track = await api(`/api/tracks/${id}`);
      if (request !== selectionRequest) return;
      selected = track;
      audio.src = `/api/tracks/${id}/audio`;
      audio.load();
      $("#cover-art").innerHTML = artContent(track.recipe.seed);
      $("#cover-art").setAttribute(
        "aria-label",
        `Seed artwork for ${track.title}`,
      );
      renderPlayerInfo();
      renderWaveform();
      synchronizeSoundField();
      try {
        localStorage.setItem("riff.selected", id);
      } catch {}
      const address = new URL(location.href);
      address.searchParams.set("recording", id);
      history.replaceState(null, "", address.href);
    }
    if (autoplay) {
      await audio.play();
    }
  } catch (error) {
    notify(error.message || "The recording could not be opened.");
  }
}
function updatePlayback() {
  const duration = Number.isFinite(audio.duration)
      ? audio.duration
      : selected?.audio.duration || 0,
    current = audio.currentTime || 0;
  $("#current-time").textContent = formatTime(current);
  $("#total-time").textContent = formatDuration(duration);
  $("#seek").max = duration || 1;
  $("#seek").value = current;
  $("#seek").setAttribute(
    "aria-valuetext",
    `${formatTime(current)} of ${formatDuration(duration)}`,
  );
  $("#played-width")?.setAttribute(
    "width",
    String(duration ? (640 * current) / duration : 0),
  );
  $("#play").innerHTML = icon(audio.paused ? "play" : "pause");
  $("#play").setAttribute(
    "aria-label",
    audio.paused ? "Play recording" : "Pause recording",
  );
  updateMiniPlayer();
}
audio.addEventListener("timeupdate", updatePlayback);
audio.addEventListener("loadedmetadata", updatePlayback);
audio.addEventListener("play", updatePlayback);
audio.addEventListener("pause", updatePlayback);
audio.addEventListener("ended", updatePlayback);
audio.addEventListener("error", () => {
  if (audio.getAttribute("src"))
    notify(
      "This audio file could not be opened. Check that it is still in the library folder.",
    );
});
async function togglePlay() {
  if (!selected) return;
  try {
    if (audio.paused) {
      await audio.play();
    } else audio.pause();
  } catch (error) {
    notify(error.message || "The recording could not be played.");
  }
}
$("#play").addEventListener("click", togglePlay);
$("#seek").addEventListener("input", () => {
  audio.currentTime = Number($("#seek").value);
  updatePlayback();
});
$("#volume").addEventListener(
  "input",
  () => (audio.volume = Number($("#volume").value)),
);
document.addEventListener("keydown", (event) => {
  if (event.key === " " && event.target === document.body) {
    event.preventDefault();
    togglePlay();
  }
  if (
    event.key === "Enter" &&
    (event.metaKey || event.ctrlKey) &&
    !$("#studio-view").hidden &&
    !$("dialog[open]")
  ) {
    event.preventDefault();
    $("#generation-form").requestSubmit();
  }
});

async function toggleFavorite(id) {
  const track = state.tracks.find((track) => track.id === id);
  if (!track) return;
  try {
    const updated = await api(`/api/tracks/${id}`, "PATCH", {
      favorite: !track.favorite,
    });
    if (selected?.id === id) {
      selected.favorite = updated.favorite;
      renderPlayerInfo();
    }
    await refresh();
  } catch (error) {
    notify(error.message);
  }
}
$("#player-favorite").addEventListener(
  "click",
  () => selected && toggleFavorite(selected.id),
);
$("#variation").addEventListener("click", () => {
  if (!selected) return;
  // A freshly generated track may expose its captured score only through
  // symbolic_plan.artifact_id. Carry that opaque reference into an ordinary
  // variation just as performance refinement and score history do; leaving
  // it in the readable ABC alone would silently trigger a new planning pass.
  const score = performanceScore(selected.recipe);
  fillRecipe(
    {
      ...selected.recipe,
      ...score,
      title: selected.title,
      parent_track_id: selected.id,
      review_id: "",
      performance_source: "",
      acoustic_source: "", decoder: {},
      render_mode: "music",
    },
    true,
  );
  saveDraft();
  showView("studio");
  $("#title").focus();
  notify("A new take, starting from the same feeling.");
});
function performanceScore(recipe) {
  const score_source = recipe.score_source || recipe.symbolic_plan?.artifact_id || "";
  const abc = recipe.abc || recipe.symbolic_plan?.abc || "";
  return { score_source, abc: score_source ? "" : abc,
    abc_draft: score_source ? recipe.abc_draft ?? recipe.symbolic_plan?.abc ?? recipe.abc ?? "" : abc };
}
$("#refine-performance").addEventListener("click", () => {
  if (!selected?.recipe?.performance) return;
  openRecipe({ ...selected.recipe, title: selected.title,
    ...performanceScore(selected.recipe),
    max_seconds: selected.recipe.performance.frames / 25,
    parent_track_id: selected.id, performance_source: selected.id, acoustic_source: "", decoder: {}, review_id: "", render_mode: "music" }, true);
  saveDraft(); showView("studio"); $("#style").focus();
  notify("The performance is kept. Explore its sound.");
});

function renderRecent() {
  const tracks = state.tracks.filter((t) => !t.archived).slice(0, 3);
  $("#recent-tracks").innerHTML = tracks.length
    ? tracks
        .map(
          (t) =>
            `<div class="recent-track"><button class="mini-cover" type="button" data-play="${t.id}" aria-label="Play ${esc(t.title)}">${artThumbnail(t.seed)}</button><div class="recent-track-info"><button type="button" data-select="${t.id}">${esc(t.title)}</button><p>${esc(formatDate(t.created))} / ${esc(t.style.split(",").slice(1, 3).join(",").trim() || "Original recording")}</p></div><span class="recent-track-time">${formatDuration(t.duration)}</span><button type="button" class="icon-button" data-detail="${t.id}" aria-label="Details for ${esc(t.title)}">${icon("more")}</button></div>`,
        )
        .join("")
    : '<p class="empty-recent">Start a take. The ones you make will collect here.</p>';
  observeArtPosters($("#recent-tracks"));
}
// Library search: every word must appear in the title, sound description, notes or genre tags, in any order.
// A "#tag" word (spaces written as hyphens, e.g. #city-pop) matches a genre tag exactly.
function searchTokens(query) {
  return query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
}
function tagToken(tag) {
  return `#${tag.toLocaleLowerCase().replace(/\s+/g, "-")}`;
}
function matchesSearch(track, tokens) {
  const tags = (track.tags || []).map(tagToken);
  const text = `${track.title} ${track.style} ${track.notes || ""} ${(track.tags || []).join(" ")}`.toLocaleLowerCase();
  return tokens.every((token) => (token.startsWith("#") && token.length > 1 ? tags.includes(token) : text.includes(token)));
}
function tagChips(track, tokens) {
  if (!track.tags?.length) return "";
  return `<div class="card-tags">${track.tags
    .map((tag) => {
      const token = tagToken(tag);
      return `<button type="button" class="tag-chip" data-tag="${esc(token)}" aria-pressed="${tokens.includes(token)}" aria-label="Show ${esc(tag)} recordings">${esc(tag)}</button>`;
    })
    .join("")}</div>`;
}
function libraryCard(t, tokens) {
  return `<article class="library-card"><button class="library-card-art" type="button" data-play="${t.id}" aria-label="Play ${esc(t.title)}">${artThumbnail(t.seed)}<span class="card-play-overlay">${icon("play")}</span></button><div class="library-card-body"><div class="library-card-title"><button type="button" data-select="${t.id}">${esc(t.title)}</button><button class="icon-button" type="button" data-favorite="${t.id}" aria-label="Favorite ${esc(t.title)}" aria-pressed="${t.favorite}">${icon("heart")}</button></div><p>${esc(t.style)}</p>${tagChips(t, tokens)}<div class="card-meta"><span>${formatDuration(t.duration)}</span><span>${esc(formatDate(t.created))}</span><button class="icon-button" type="button" data-detail="${t.id}" aria-label="Details for ${esc(t.title)}">${icon("more")}</button></div></div></article>`;
}
const libraryPageSize = 24;
let libraryVersion = 0, libraryRenderedVersion = -1, libraryQueryKey = "";
let libraryMatches = [], libraryShown = 0;
function appendLibraryPage(count = libraryPageSize) {
  const tokens = searchTokens($("#search").value);
  const end = Math.min(libraryShown + count, libraryMatches.length);
  $("#library-grid").insertAdjacentHTML("beforeend", libraryMatches.slice(libraryShown, end)
    .map((t) => libraryCard(t, tokens)).join(""));
  libraryShown = end;
  $("#library-more").hidden = libraryShown >= libraryMatches.length;
  $("#library-progress").textContent = libraryMatches.length ? `${libraryShown} of ${libraryMatches.length} recordings` : "";
  observeArtPosters($("#library-grid"));
}
function renderLibrary() {
  if ($("#library-view").hidden) return;
  const query = $("#search").value.trim().toLocaleLowerCase();
  const tokens = searchTokens(query);
  let tracks = state.tracks.filter(
    (t) =>
      (filter === "archive" ? t.archived : !t.archived) &&
      (filter !== "favorites" || t.favorite) &&
      matchesSearch(t, tokens),
  );
  tracks.sort((a, b) =>
    $("#sort").value === "name"
      ? a.title.localeCompare(b.title)
      : $("#sort").value === "oldest"
        ? a.created - b.created
        : b.created - a.created,
  );
  $("#library-description").textContent =
    `${state.tracks.filter((t) => !t.archived).length} ${state.tracks.filter((t) => !t.archived).length === 1 ? "recording" : "recordings"}, and room for whatever comes next.`;
  const key = JSON.stringify([query, filter, $("#sort").value]);
  if (libraryRenderedVersion !== libraryVersion || libraryQueryKey !== key) {
    const limit = libraryQueryKey === key ? Math.max(libraryShown, libraryPageSize) : libraryPageSize;
    libraryMatches = tracks;
    libraryRenderedVersion = libraryVersion;
    libraryQueryKey = key;
    libraryShown = 0;
    $("#library-grid").replaceChildren();
    appendLibraryPage(limit);
  }
  $("#library-empty").hidden = tracks.length > 0;
  $("#empty-title").textContent = query
    ? "Try a different search."
    : filter === "favorites"
      ? "Keep the ones you love close."
      : filter === "archive"
        ? "A place for earlier takes."
        : "A collection starts with a sound.";
  $("#empty-description").textContent = query
    ? "Try another title, sound, genre, or note."
    : filter === "favorites"
      ? "Tap a heart on any recording to collect it here."
      : filter === "archive"
        ? "Return to earlier takes whenever you like."
        : "Make your first recording in the studio.";
  renderHistory();
}
$$("[data-filter]").forEach((button) =>
  button.addEventListener("click", () => {
    filter = button.dataset.filter;
    $$("[data-filter]").forEach((b) => {
      b.classList.toggle("active", b === button);
      b.setAttribute("aria-pressed", String(b === button));
    });
    renderLibrary();
  }),
);
$("#library-more").addEventListener("click", () => appendLibraryPage());
const libraryMoreObserver = new IntersectionObserver(entries => {
  if (entries.some(entry => entry.isIntersecting) && !$("#library-more").hidden && !$("#library-view").hidden)
    appendLibraryPage();
}, { rootMargin: "400px 0px" });
libraryMoreObserver.observe($("#library-more"));
$("#search").addEventListener("input", renderLibrary);
// A genre chip adds its tag to the search, or takes it back out when it is already there.
$("#library-grid").addEventListener("click", (event) => {
  const chip = event.target.closest("[data-tag]");
  if (!chip) return;
  const tokens = searchTokens($("#search").value);
  const token = chip.dataset.tag;
  $("#search").value = (tokens.includes(token) ? tokens.filter((t) => t !== token) : [...tokens, token]).join(" ");
  renderLibrary();
});
$("#sort").addEventListener("change", renderLibrary);
document.addEventListener("click", async (event) => {
  const play = event.target.closest("[data-play]"),
    select = event.target.closest("[data-select]"),
    favorite = event.target.closest("[data-favorite]"),
    detail = event.target.closest("[data-detail]");
  if (play) {
    await selectTrack(play.dataset.play, true);
  }
  if (select) {
    await selectTrack(select.dataset.select);
    showView("studio");
  }
  if (favorite) await toggleFavorite(favorite.dataset.favorite);
  if (detail) await openDetails(detail.dataset.detail);
});

// Preview on a single audio clock. Saving always starts from the two original
// recordings on disk, independent of browser sample rate and playback volume.
let mixPreview;
function stopMix() {
  if (!mixPreview) return;
  mixPreview.request.abort();
  mixPreview.context.close();
  mixPreview = null;
  $("#walzer-listen").textContent = "Preview mix";
}

function mixSettings() {
  const choice = $("#walzer-choice").value;
  const program = detailTrack.recipe.walzer;
  return {
    base: program ? choice : $("#walzer-backing").value || detailTrack.id,
    layer: program ? detailTrack.id : choice,
    balance: $("#walzer-balance").valueAsNumber / 100,
    offset: $("#walzer-offset").valueAsNumber,
  };
}

function setBalance() {
  const ratio = $("#walzer-balance").valueAsNumber;
  $("#walzer-percent").value = ratio + "%";
  if (!mixPreview) return;
  const { gains, context } = mixPreview;
  [1 - ratio / 100, ratio / 100].forEach((level, i) =>
    gains[i].gain.setTargetAtTime(level * audio.volume, context.currentTime, 0.01));
}

function setupWalzer(track, program) {
  stopMix();
  const passes = $("#walzer-passes");
  passes.replaceChildren();
  $("#download-format").textContent = program?.format === "abc" ? "Download .abc" : "Download .music.js";
  if (program?.levels.length > 1) {
    program.levels.forEach((level, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "text-button";
      button.textContent = "Play pass " + (index + 1) + " · " + Math.round(level * 100) + "%";
      button.onclick = async () => {
        stopMix();
        await selectTrack(track.id);
        if (selected?.id !== track.id) return;
        audio.currentTime = index * program.passFrames / program.rate;
        try { await audio.play(); }
        catch (error) { errorMessage("#detail-error", error.message); }
      };
      passes.append(button);
    });
  }
  // Rebalance from the original recordings, keeping the finished mix
  // available as a backing for another layer. A source can be archived.
  const mix = track.recipe.walzer_mix;
  const base = mix && state.tracks.find(t => t.id === track.recipe.parent_track_id);
  const layer = mix && state.tracks.find(t => t.id === track.recipe.walzer_layer_id && t.walzer);
  const reopen = base && layer;
  const backing = $("#walzer-backing");
  backing.replaceChildren();
  backing.parentElement.hidden = !reopen;
  if (reopen) {
    backing.append(new Option(base.title, base.id), new Option("This mix · " + track.title, track.id));
  }
  const choices = state.tracks.filter(t => t.id !== track.id &&
    ((!t.archived && (program || t.walzer)) || (reopen && t.id === layer.id)));
  if (program) choices.sort((a, b) => Number(a.walzer) - Number(b.walzer));
  $("#walzer-mix").hidden = !choices.length;
  $("#walzer-mix").open = false;
  $("#walzer-choice-label").textContent = program ? "Layer over" : reopen ? "Walzer part" : "Add Walzer part";
  $("#walzer-choice").replaceChildren(...choices.map(t => new Option(t.title, t.id)));
  if (reopen) $("#walzer-choice").value = layer.id;
  $("#walzer-offset").value = reopen ? mix.offset : 0;
  $("#walzer-balance").value = reopen ? mix.balance * 100 : 35;
  setBalance();
}

function validMix() {
  const data = mixSettings();
  const original = state.tracks.find(t => t.id === data.base);
  if (!original || !data.layer) throw new Error("Choose both recordings.");
  if (!(data.offset >= 0 && data.offset < original.duration))
    throw new Error("Start the Walzer part within the recording.");
  return data;
}

$("#walzer-balance").addEventListener("input", setBalance);
$("#walzer-offset").addEventListener("input", stopMix);
$("#walzer-choice").addEventListener("change", stopMix);
$("#walzer-backing").addEventListener("change", stopMix);
$("#track-dialog").addEventListener("close", stopMix);
$("#walzer-mix").addEventListener("toggle", event => {
  if (!event.target.open) stopMix();
});
$("#walzer-listen").addEventListener("click", async () => {
  if (mixPreview) return stopMix();
  errorMessage("#detail-error");
  let preview;
  try {
    const { base, layer, offset } = validMix();
    audio.pause();
    const context = new AudioContext();
    const gains = [context.createGain(), context.createGain()];
    preview = mixPreview = { context, gains, request: new AbortController() };
    $("#walzer-listen").textContent = "Stop preview";
    await context.resume();
    const buffers = await Promise.all([base, layer].map(async id => {
      const response = await fetch("/api/tracks/" + id + "/audio", {signal: preview.request.signal});
      if (!response.ok) throw new Error("Could not open a recording.");
      return context.decodeAudioData(await response.arrayBuffer());
    }));
    if (preview !== mixPreview) return;
    const start = context.currentTime + 0.05;
    let active = buffers.length;
    buffers.forEach((buffer, index) => {
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(gains[index]).connect(context.destination);
      source.onended = () => {
        if (--active === 0 && preview === mixPreview) stopMix();
      };
      source.start(start + (index ? offset : 0));
    });
    setBalance();
  } catch (error) {
    if (preview !== mixPreview) return;
    stopMix();
    errorMessage("#detail-error", error.message);
  }
});

$("#walzer-save").addEventListener("click", async event => {
  const button = event.currentTarget;
  const track = detailTrack;
  const panel = $("#track-dialog");
  button.disabled = true;
  stopMix();
  errorMessage("#detail-error");
  try {
    const take = await api("/api/v1/operations/walzer.mix", "POST", validMix());
    await refresh();
    if (panel.open && detailTrack === track) {
      panel.close();
      await selectTrack(take.id, true);
    }
    notify("Mix saved to your library.");
  } catch (error) {
    if (panel.open && detailTrack === track) errorMessage("#detail-error", error.message);
    else notify(error.message);
  } finally {
    button.disabled = false;
  }
});

async function openDetails(id) {
  try {
    detailTrack = await api(`/api/tracks/${id}`);
    $("#edit-title").value = detailTrack.title;
    $("#edit-notes").value = detailTrack.notes;
    $("#detail-style").textContent = detailTrack.recipe.style;
    const lyrics = detailTrack.lyrics;
    $("#detail-lyrics").textContent =
      lyrics?.state === "recorded"
        ? lyrics.text
        : lyrics?.state === "instrumental"
          ? "Instrumental"
          : "Lyrics weren't retained for this recording";
    const program = detailTrack.recipe.walzer;
    setupWalzer(detailTrack, program);
    $("#detail-walzer").hidden = !program;
    $("#detail-walzer").open = false;
    $("#walzer-source").textContent = program?.source || "";
    $("#walzer-layers").textContent = program
      ? program.tracks.join(" · ") + " / Intensity " + program.levels.join(" → ")
      : "";
    $("#detail-settings").textContent = program
      ? `Walzer ${program.version} / ${program.bpm} BPM / ${program.bars} bars / ${program.notes} notes`
      : detailTrack.recipe.walzer_mix
        ? `Walzer mix / ${Math.round(detailTrack.recipe.walzer_mix.balance * 100)}% at ${detailTrack.recipe.walzer_mix.offset} s`
        : `Seed ${detailTrack.recipe.seed} / ${detailTrack.recipe.steps} steps / ${detailTrack.recipe.cot === "off" ? "Direct" : detailTrack.recipe.cot === "melody" ? "Melody" : "Melody & chords"}`;
    for (const adapter of detailTrack.recipe.lora_provenance || []) {
      $("#detail-settings").textContent += ` / ${adapter.name || adapter.source?.repo || "LoRA " + adapter.id.slice(0, 8)}: ` +
        adapter.stages.map(stage => `${stage === "ar" ? "composition" : "sound"} ${adapter[stage + "_scale"]}`).join(", ") +
        (adapter.license ? ` (${adapter.license})` : "");
    }
    const peak =
      detailTrack.metrics.peak_process_memory_bytes || detailTrack.metrics.macos_lifetime_peak_footprint_bytes_observed;
    $("#track-facts").innerHTML =
      `<span>${formatDuration(detailTrack.audio.duration)}</span><span>${detailTrack.audio.sample_rate / 1000} kHz stereo</span>${peak ? `<span>${(peak / 1024 ** 3).toFixed(2)} GiB peak</span>` : ""}`;
    $("#archive-track").textContent = detailTrack.archived
      ? "Restore recording"
      : "Archive recording";
    $("#export-audio").href = `/api/tracks/${id}/audio?download=1`;
    $("#export-recipe").href = `/api/tracks/${id}/recipe`;
    errorMessage("#detail-error");
    window.RiffAcoustics?.details(detailTrack);
    window.RiffLineage?.details(detailTrack);
    $("#track-dialog").showModal();
  } catch (error) {
    notify(error.message);
  }
}
$("#download-program").addEventListener("click", () => {
  const source = detailTrack?.recipe.walzer?.source;
  if (!source) return;
  const url = URL.createObjectURL(new Blob([source], { type: "text/plain" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = detailTrack.title + (detailTrack.recipe.walzer.format === "abc" ? ".abc" : ".music.js");
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

$("#track-details").addEventListener(
  "click",
  () => selected && openDetails(selected.id),
);
$("#copy-listening-link").addEventListener("click", async () => {
  if (!detailTrack) return;
  try {
    await navigator.clipboard.writeText(listeningLink(detailTrack.id));
    notify("Listening link copied.");
  } catch {
    errorMessage(
      "#detail-error",
      `Listening link: ${listeningLink(detailTrack.id)}`,
    );
  }
});
$("#track-edit-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!detailTrack) return;
  const button = $("button[type=submit]", $("#track-edit-form"));
  button.disabled = true;
  try {
    const updated = await api(`/api/tracks/${detailTrack.id}`, "PATCH", {
      title: $("#edit-title").value,
      notes: $("#edit-notes").value,
    });
    if (selected?.id === updated.id) {
      selected = updated;
      renderPlayerInfo();
    }
    await refresh();
    $("#track-dialog").close();
    notify("Recording notes saved.");
  } catch (error) {
    errorMessage("#detail-error", error.message);
  } finally {
    button.disabled = false;
  }
});
$("#archive-track").addEventListener("click", async () => {
  if (!detailTrack) return;
  try {
    await api(`/api/tracks/${detailTrack.id}`, "PATCH", {
      archived: !detailTrack.archived,
    });
    $("#track-dialog").close();
    await refresh();
    notify(
      detailTrack.archived
        ? "Recording restored."
        : "Recording archived. You can restore it from the library.",
    );
  } catch (error) {
    errorMessage("#detail-error", error.message);
  }
});
$("#delete-track").addEventListener("click", async () => {
  if (!detailTrack) return;
  const track = detailTrack, button = $("#delete-track");
  if (!confirm(`Delete “${track.title}” and its WAV permanently?\n\nOther takes stay usable. Saved videos are kept. This cannot be undone.`)) return;
  button.disabled = true;
  try {
    const result = await api(`/api/tracks/${track.id}`, "DELETE", {});
    ++selectionRequest;
    $("#track-dialog").close();
    detailTrack = null;
    await refresh();
    notify(result.warning || "Song deleted.");
  } catch (error) {
    if ($("#track-dialog").open) errorMessage("#detail-error", error.message);
    else notify(error.message);
  } finally { button.disabled = false; }
});
$("#export-art").addEventListener("click", async () => {
  if (!detailTrack) return;
  const track = detailTrack, canvas = document.createElement("canvas");
  canvas.width = 1760; canvas.height = 1360;
  await RiffArtwork.ready();
  drawSeedArtwork(canvas.getContext("2d"), canvas.width, canvas.height, track.recipe.seed, 0, [], artworkAppearance());
  const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
  if (!blob) { notify("The artwork could not be exported."); return; }
  const url = URL.createObjectURL(blob), link = document.createElement("a");
  link.href = url;
  link.download = `${track.title}.png`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

function renderQueue() {
  const active = state.jobs.filter((j) =>
    ["queued", "running", "cancelling"].includes(j.status),
  );
  $("#queue-panel").hidden = !active.length;
  const live = state.live,
    running = active.find((j) => j.status !== "queued");
  if (running) {
    const stage =
      running.status === "cancelling"
        ? "Stopping this take"
        : live?.stage || "Preparing the studio";
    const stageIndex = live?.stage_index || 0;
    const id = running.id;
    if ($("#live-job").dataset.jobId !== id) {
      $("#live-job").dataset.jobId = id;
      $("#live-job").innerHTML =
        `<div class="job-heading"><h3></h3><button type="button" class="text-button" data-cancel="${id}">Cancel take</button></div><div class="live-stage"><span class="spinner" aria-hidden="true"></span><span id="live-stage-text"></span></div><div class="stage-dots" aria-hidden="true">${Array(4).fill("<span></span>").join("")}</div><div class="live-metrics"><span id="live-time"></span><span id="live-memory"></span></div>`;
    }
    $("#live-job h3").textContent = running.title;
    const progress = live?.stage_progress;
    $("#live-stage-text").textContent =
      running.status !== "cancelling" && Number.isFinite(progress)
        ? `${stage} · ${Math.floor(progress * 100)}%`
        : stage;
    $("#live-time").textContent = `${formatTime(live?.elapsed || 0)} elapsed`;
    $("#live-memory").textContent = live?.footprint
      ? `${(live.footprint / 1024 ** 3).toFixed(2)} GiB in use`
      : "";
    $$(".stage-dots span").forEach((span, index) => {
      span.classList.toggle("done", index < stageIndex);
      span.classList.toggle("current", index === stageIndex);
    });
    $("[data-cancel]", $("#live-job")).disabled =
      running.status === "cancelling";
  } else {
    $("#live-job").innerHTML = "";
    $("#live-job").dataset.jobId = "";
  }
  const queued = active.filter((j) => j.status === "queued")
    .sort((a, b) => (a.queue_position ?? a.created) - (b.queue_position ?? b.created) || a.created - b.created || a.id.localeCompare(b.id));
  const signature = JSON.stringify(queued.map((j) => [j.id, j.title]));
  if ($("#queued-jobs").dataset.signature !== signature) {
    const focused = $("#queued-jobs").contains(document.activeElement) ? document.activeElement : null;
    const focusKey = focused?.dataset.queueMove ? `[data-queue-move="${focused.dataset.queueMove}"][data-job="${focused.dataset.job}"]`
      : focused?.dataset.cancel ? `[data-cancel="${focused.dataset.cancel}"]` : null;
    $("#queued-jobs").dataset.signature = signature;
    $("#queued-jobs").innerHTML = queued
      .map(
        (j, index) =>
          `<div class="queued-job" data-queued-job="${j.id}"><span class="queue-number" aria-label="Queue position ${index + 1}">${String(index + 1).padStart(2, "0")}</span><strong>${esc(j.title)}</strong><div class="queue-order" role="group" aria-label="Order ${esc(j.title)}"><button type="button" class="icon-button" data-queue-move="up" data-job="${j.id}" aria-label="Move ${esc(j.title)} earlier" aria-disabled="${index === 0}">${icon("up")}</button><button type="button" class="icon-button" data-queue-move="down" data-job="${j.id}" aria-label="Move ${esc(j.title)} later" aria-disabled="${index === queued.length - 1}">${icon("chevron")}</button></div><button type="button" class="icon-button" data-cancel="${j.id}" aria-label="Cancel ${esc(j.title)}">${icon("close")}</button></div>`,
      )
      .join("");
    if (focusKey) $(focusKey, $("#queued-jobs"))?.focus({ preventScroll: true });
  }
  $("#generate-label").textContent = busySubmit
    ? "Adding your take…"
    : window.RiffAcoustics?.attached() ? "Finish audio"
    : active.length
      ? "Add to queue"
      : $("#render-mode").value === "plan" ? "Compose score" : $("#render-mode").value === "sound" ? "Create sound" : $("#render-mode").value === "performance" ? "Create performance" : draftOrigin.performance_source ? "Render performance" : "Generate take";
  $("#generate").disabled = busySubmit || !connected || (window.RiffAcoustics?.attached() ? !window.RiffAcoustics.ready() : !state.engine.ready);
  $("#engine-label").textContent = !connected
    ? "Reconnecting…"
    : running
      ? "Making music"
      : "";
  $("#engine-label").parentElement.hidden = connected && !running;
  $("#generation-footnote").textContent = !connected
    ? "Open Riff to reconnect to your studio."
    : active.length
      ? "Takes run one at a time. Keep writing while you wait."
      : "";
  $("#generation-footnote").parentElement.hidden = connected;
}
let historyLimit = 24;
$("#history-more").addEventListener("click", () => { historyLimit += 24; renderHistory(); });
function renderHistory() {
  if ($("#library-view").hidden) return;
  const jobs = state.jobs.slice().reverse().slice(0, historyLimit);
  $("#history-more").hidden = historyLimit >= state.jobs.length;
  const history = $("#job-history"), signature = JSON.stringify(jobs);
  if (history.dataset.signature === signature) return;
  history.dataset.signature = signature;
  const focused = history.contains(document.activeElement) ? document.activeElement : null;
  const focusAction = ["finish-audio", "finish-performance", "revisit", "play"].find(name => focused?.hasAttribute(`data-${name}`));
  const focusSelector = focusAction ? `[data-${focusAction}="${focused.getAttribute(`data-${focusAction}`)}"]` : "";
  const names = {
    done: "Ready to play",
    performed: "Performance ready",
    synthesized: "Ready to finish",
    planned: "Score ready",
    failed: "Couldn’t finish",
    cancelled: "Cancelled",
    interrupted: "Interrupted",
    queued: "Queued",
    running: "Generating",
    cancelling: "Stopping",
  };
  $("#job-history").innerHTML = jobs.length
    ? jobs
        .map(
          (job) =>
            `<div class="history-item ${esc(job.status)}"><div><strong>${esc(job.title)}</strong><p>${esc(job.error || formatDate(job.created))}</p></div><span class="history-status">${names[job.status] || esc(job.status)}</span>${job.track_id ? `<button type="button" class="text-button" data-play="${job.track_id}">Listen</button>` : job.acoustic_source ? `<button type="button" class="text-button" data-finish-audio="${job.id}">Finish audio</button>` : job.performance_available ? `<button type="button" class="text-button" data-finish-performance="${job.id}">Render performance</button>` : ["failed", "cancelled", "interrupted"].includes(job.status) ? `<button type="button" class="text-button" data-revisit="${job.id}">Reopen draft</button>` : ""}</div>`,
        )
        .join("")
    : '<p class="history-empty">New takes and their progress will appear here.</p>';
  window.RiffAcoustics?.actions();
  if (focusSelector) history.querySelector(focusSelector)?.focus({ preventScroll: true });
}
document.addEventListener("click", async (event) => {
  const move = event.target.closest("[data-queue-move]");
  if (move) {
    if (move.getAttribute("aria-disabled") === "true") return;
    move.setAttribute("aria-disabled", "true");
    try {
      const result = await api(`/api/jobs/${move.dataset.job}/move`, "POST", { direction: move.dataset.queueMove });
      await refresh();
      notify(`Queue position ${result.position}`);
    } catch (error) {
      move.setAttribute("aria-disabled", "false");
      notify(error.message);
      await refresh();
    }
    return;
  }
  const finish = event.target.closest("[data-finish-performance]");
  if (finish) {
    try {
      const job = await api(`/api/jobs/${finish.dataset.finishPerformance}`);
      const recipe = job.recipe;
      openRecipe({ ...recipe, performance_source: job.id, render_mode: "music",
        acoustic_source: "", decoder: {},
        ...performanceScore(recipe),
        max_seconds: recipe.performance.frames / 25 });
      $("#style").focus();
      notify("Your performance is ready to shape.");
    } catch (error) { notify(error.message); }
    return;
  }
  const cancel = event.target.closest("[data-cancel]"),
    revisit = event.target.closest("[data-revisit]");
  if (cancel) {
    cancel.disabled = true;
    try {
      const result = await api(
        `/api/jobs/${cancel.dataset.cancel}/cancel`,
        "POST",
        {},
      );
      await refresh();
      notify(
        result.status === "cancelling"
          ? "Stopping this take. Your words are still here."
          : "Take cancelled. Your words are still here.",
      );
    } catch (error) {
      cancel.disabled = false;
      notify(error.message);
    }
  }
  if (revisit) {
    try {
      const job = await api(`/api/jobs/${revisit.dataset.revisit}`);
      openRecipe(job.recipe);
      notify("The take is back on your writing desk.");
    } catch (error) {
      notify(error.message);
    }
  }
});
$("#generation-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (busySubmit) return;
  busySubmit = true;
  errorMessage("#form-error");
  renderQueue();
  try {
    const submitted = formRecipe();
    window.RiffAcoustics?.validate();
    const job = await queueTake("/api/generations", submitted);
    if (JSON.stringify(formRecipe()) === JSON.stringify(submitted)) {
      fillRecipe({
        ...submitted,
        ...job.recipe,
        seed: submitted.seed,
        lyrics_draft: ["free", "instrumental"].includes(submitted.mode)
          ? submitted.lyrics_draft
          : job.recipe.lyrics,
      });
    }
    notify(`“${job.recipe.title}” is on its way.`);
    saveDraft();
    await refresh();
    if (matchMedia("(max-width:760px)").matches)
      $("#queue-panel").scrollIntoView({ behavior: "smooth", block: "center" });
  } catch (error) {
    errorMessage("#form-error", error.message);
  } finally {
    busySubmit = false;
    renderQueue();
  }
});

async function refresh() {
  const request = ++refreshRequest;
  const revision = state.catalog_revision;
  const response = await api(`/api/state${revision === undefined ? "" : `?catalog_revision=${encodeURIComponent(revision)}`}`);
  // Older servers still send complete state; newer ones omit an unchanged catalog.
  const catalogChanged = Array.isArray(response.tracks);
  const next = { ...state, ...response };
  // A poll started before a mutation can finish after its explicit refresh.
  // Never replace that newer state with the delayed pre-mutation snapshot.
  if (request < appliedRefreshRequest) return;
  appliedRefreshRequest = request;
  connected = true;

  const added = next.tracks.filter((track) => !latestTrackIds.has(track.id));
  const oldJobs = new Map(state.jobs.map((job) => [job.id, job.status]));
  state = next;
  if (selected && !next.tracks.some(track => track.id === selected.id)) {
    ++selectionRequest;
    audio.pause(); audio.removeAttribute("src"); audio.load();
    selected = null;
    try { localStorage.removeItem("riff.selected"); } catch {}
    const address = new URL(location.href); address.searchParams.delete("recording");
    history.replaceState(null, "", address.href);
    renderPlayerInfo(); renderWaveform();
  }
  window.RiffUpdate?.render(next);
  renderWriting();
  window.RiffControls?.render(next);
  window.RiffAcoustics?.render(next);
  window.RiffLoRAs?.render(next);
  window.RiffScore?.update(next);
  window.RiffCompare?.render();
  window.RiffFamilies?.render(next);
  $("#library-count").textContent = state.tracks.filter(
    (t) => !t.archived,
  ).length;

  if (catalogChanged) {
    const tracksSignature = JSON.stringify(next.tracks);
    if (tracksSignature !== savedTracksSignature) {
      libraryVersion++;
      renderRecent();
      savedTracksSignature = tracksSignature;
    }
    const presetsSignature = JSON.stringify(next.presets);
    if (presetsSignature !== savedPresetsSignature) {
      renderPresets();
      savedPresetsSignature = presetsSignature;
    }
    renderLibrary();
  }
  renderQueue();
  if (firstLoad) {
    window.RiffUpdate?.restoreFields();
    let preferred = window.RiffUpdate?.preferredTrack() || new URL(location.href).searchParams.get("recording");
    try {
      preferred ||= localStorage.getItem("riff.selected");
    } catch {}
    const first =
      state.tracks.find((t) => t.id === preferred) ||
      state.tracks.find((t) => !t.archived);
    if (first) await selectTrack(first.id);
    firstLoad = false;
    await window.RiffUpdate?.restoreContext();
  } else if (added.length) {
    notify(`“${added[0].title}” is ready to listen.`);
    if (audio.paused && !$("#producer-panel").open && !$("#take-comparison").open && !$("dialog[open]"))
      await selectTrack(added[0].id);
  }
  next.jobs
    .filter(
      (job) =>
        ["failed", "interrupted"].includes(job.status) &&
        oldJobs.get(job.id) &&
        oldJobs.get(job.id) !== job.status,
    )
    .forEach((job) => notify(`${job.title}: ${job.error}`));
  latestTrackIds = new Set(state.tracks.map((t) => t.id));
  renderReviews();
}
async function poll() {
  try {
    await refresh();
  } catch {
    connected = false;
    renderQueue();
  } finally {
    pollTimer = setTimeout(poll, document.hidden ? 8000 : 2000);
  }
}
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    clearTimeout(pollTimer);
    poll();
  }
});

const example = {
  title: "",
  lyrics: "",
  style: "",
  mode: "free",
  lyrics_source: "none",
  max_seconds: 30,
  steps: 8,
  cot: "off",
  seed: "",
  abc: "",
};
try {
  const stored = window.RiffUpdate?.draft() || JSON.parse(localStorage.getItem("riff.draft") || "null");
  fillRecipe(stored || example);
  if (stored) $("#draft-status").textContent = "Draft restored";
} catch {
  fillRecipe(window.RiffUpdate?.draft() || example);
  $("#draft-status").textContent = "Draft in this tab";
}
window.RiffUpdate?.restoreFields();
$("#cover-art").innerHTML = artContent("reed0f_cobalt8d82");
renderWaveform();
renderPlayerInfo();
showView(location.hash === "#library" ? "library" : "studio", false);
poll();
