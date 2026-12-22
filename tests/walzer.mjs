import assert from "node:assert/strict";
import { launch } from "./browser-launch.mjs";

// Use only the disposable library from tests/all-browser.mjs.
const base = process.env.RIFF_TEST_TRACK;
assert(base && process.env.RIFF_URL);
const browser = await launch({ headless: true, executablePath: process.env.RIFF_BROWSER_EXECUTABLE });
try {
  for (const width of [1280, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 856 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(process.env.RIFF_URL);
    await page.waitForSelector("#track-details:enabled", {state: "attached"});
    if (!await page.locator("#score-open").isVisible()) await page.locator(".creative-controls > summary").click();
    await page.locator("#score-open").click();
    if (!await page.locator("#score-source").isVisible()) await page.getByText("Edit ABC notation", { exact: true }).click();
    const abc = "X:1\nM:4/4\nL:1/4\nQ:1/4=120\nK:C\nV:1\nCDEF|\nV:2\n[CEG]4|";
    await page.locator("#score-source").fill(abc);
    await page.locator("#score-voices button[aria-pressed=true]").first().click();
    await page.locator("#walzer-sound").selectOption("pluck");
    const render = page.waitForResponse(r => r.url().endsWith("/api/v1/operations/walzer.render"));
    await page.locator("#walzer-make").click();
    const layer = await (await render).json();
    assert.equal(layer.notes, 3);
    await page.waitForFunction(id => selected.id === id && !audio.paused, layer.id);
    // Reopen the library take in a fresh editor. A replay must use the
    // original instrument and selected part even with an identical ABC draft.
    await page.reload();
    await page.waitForFunction(id => selected?.id === id, layer.id);
    await page.locator("#score-open-player").click();
    assert.equal(await page.locator("#score-source").inputValue(), abc);
    assert.equal(await page.locator("#walzer-sound").inputValue(), "pluck");
    const selection = () => page.locator("#score-voices button").evaluateAll(
      buttons => buttons.map(button => button.getAttribute("aria-pressed")));
    assert.deepEqual(await selection(), ["false", "true"]);
    await page.locator("#score-voices button").first().click();
    await page.locator("#walzer-sound").selectOption("keys");
    await page.keyboard.press("Escape");
    await page.locator("#score-open-player").click();
    assert.equal(await page.locator("#walzer-sound").inputValue(), "pluck");
    assert.deepEqual(await selection(), ["false", "true"]);
    await page.keyboard.press("Escape");
    await page.locator("#track-details").click();
    await page.locator("#detail-walzer summary").click();
    assert.equal(await page.locator("#walzer-source").textContent(), abc);
    await page.locator("#detail-walzer summary").click();
    await page.locator("#walzer-mix summary").click();
    await page.locator("#walzer-choice").selectOption(base);
    await page.locator("#walzer-offset").fill("0.30");
    await page.locator("#walzer-listen").click();
    await page.waitForFunction(() => mixPreview?.gains[0].gain.value < 0.7);
    await page.locator("#walzer-balance").fill("47");
    await page.waitForFunction(() => Math.abs(mixPreview.gains[1].gain.value - 0.47 * audio.volume) < 0.01);
    assert(await page.locator("#track-dialog").evaluate(n => n.scrollWidth <= n.clientWidth + 1));
    const saved = page.waitForResponse(r => r.url().endsWith("/api/v1/operations/walzer.mix"));
    await page.locator("#walzer-save").click();
    const mix = await (await saved).json();
    assert.deepEqual(mix, {id: mix.id, base, layer: layer.id, balance: 0.47, offset: 0.3});
    await page.waitForFunction(id => selected.id === id && !mixPreview && !audio.paused, mix.id);
    await page.locator("#track-details").click();
    await page.locator("#walzer-mix summary").click();
    assert.equal(await page.locator("#walzer-backing").inputValue(), base);
    assert.equal(await page.locator("#walzer-choice").inputValue(), layer.id);
    assert.equal(await page.locator("#walzer-offset").inputValue(), "0.3");
    assert.equal(await page.locator("#walzer-balance").inputValue(), "47");
    assert(await page.locator("#track-dialog").evaluate(n => n.scrollWidth <= n.clientWidth + 1));
    await page.locator("#walzer-balance").fill("29");
    const revised = page.waitForResponse(r => r.url().endsWith("/api/v1/operations/walzer.mix"));
    await page.locator("#walzer-save").click();
    const remix = await (await revised).json();
    assert.notEqual(remix.id, mix.id);
    assert.deepEqual(remix, {id: remix.id, base, layer: layer.id, balance: 0.29, offset: 0.3});
    await page.waitForFunction(id => selected.id === id, remix.id);
    await page.locator("#track-details").click();
    await page.locator("#walzer-mix summary").click();
    await page.locator("#walzer-backing").selectOption(remix.id);
    const stacked = page.waitForResponse(r => r.url().endsWith("/api/v1/operations/walzer.mix"));
    await page.locator("#walzer-save").click();
    assert.equal((await (await stacked).json()).base, remix.id);
    assert.deepEqual(errors, []);
    await page.close();
  }
} finally {
  await browser.close();
}
