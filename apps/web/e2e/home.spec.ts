import { test, expect } from "@playwright/test";

// The homepage is static + client islands for the real media (HeroStage,
// NarratorTabs, looping recordings) — no API calls, so these tests only drive
// the web app. ponytail: one file, not a suite per section.

const SECTION_HEADINGS = [
  "From new chapter to upload, on autopilot.",
  "The lettering comes off. The art stays.",
  "A voice for every kind of story.",
  "Chapter 200 still remembers chapter 1.",
  "Want to change something? You can change all of it.",
  "Already pay for Claude or ChatGPT? Put it to work.",
  "Four ways to make tonight’s recap.",
  "Go wild. Pay only for what you use.",
  "Questions before you apply.",
  "Tonight’s chapter is already out.",
];

test("home renders the h1 and every section heading", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Chapter in.");
  for (const heading of SECTION_HEADINGS) {
    await expect(page.getByRole("heading", { name: heading })).toBeVisible();
  }
});

test("text removal: the divider moves and the examples switch", async ({ page }) => {
  await page.goto("/");
  const section = page.locator("#clean");
  const slider = section.getByRole("slider");
  await slider.fill("20");
  await expect(slider).toHaveValue("20");
  await section.getByRole("button", { name: "Sound effects" }).click();
  await expect(section.getByRole("button", { name: "Sound effects" })).toHaveAttribute("aria-pressed", "true");
  await expect(section.locator('img[src="/home/clean-kaboom-after.webp"]')).toBeVisible();
});

test("nav 'Join the beta' links to /beta", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("banner").getByRole("link", { name: "Join the beta" })).toHaveAttribute("href", "/beta");
});

test("all five narrators are shown, each with a sample line", async ({ page }) => {
  await page.goto("/");
  const section = page.locator("#narrators");
  for (const name of ["The Riot", "Descent", "The Witness", "The Ghost", "The Herald"]) {
    await expect(section.getByRole("heading", { name })).toBeVisible();
  }
  await expect(section.locator("blockquote")).toHaveCount(5);
});

test("step 5 render demo follows the clip", async ({ page }) => {
  await page.goto("/");
  const video = page.locator('video[src="/home/render.mp4"]');
  await video.scrollIntoViewIfNeeded();
  await video.evaluate((v: HTMLVideoElement) => {
    v.currentTime = 6.5; // ~48% of the 13.7 s clip
    v.dispatchEvent(new Event("timeupdate"));
  });
  await expect(page.getByText(/^(4[0-9]|5[0-9])%$/)).toBeVisible();
});

test("hero plays the real chapter clip with captions and a sound toggle", async ({ page }) => {
  await page.goto("/");
  const hero = page.locator("#top");
  await expect(hero.locator("video")).toHaveAttribute("src", "/home/hero.mp4");
  await expect(hero).toContainText("Before Pepper can turn,");
  const sound = hero.getByRole("button", { name: "Hear it" });
  await sound.click();
  await expect(hero.getByRole("button", { name: "Sound on" })).toHaveAttribute("aria-pressed", "true");
  expect(await hero.locator("video").evaluate((v: HTMLVideoElement) => v.muted)).toBe(false);
});

test("FAQ details toggle", async ({ page }) => {
  await page.goto("/");
  const question = page.getByText("What does “bring your own model” mean?");
  const details = page.locator("details", { has: question });

  await expect(details).not.toHaveJSProperty("open", true);
  await question.click();
  await expect(details).toHaveJSProperty("open", true);
  await question.click();
  await expect(details).not.toHaveJSProperty("open", true);
});

test("no horizontal scroll at phone width, and no console errors", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  page.on("pageerror", (err) => errors.push(err.message));

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
  expect(overflow).toBe(true);
  expect(errors).toEqual([]);
});
