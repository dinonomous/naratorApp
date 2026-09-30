import { test, expect } from "@playwright/test";

// The homepage is static + client islands for the real media (HeroStage,
// NarratorTabs, looping recordings) — no API calls, so these tests only drive
// the web app. ponytail: one file, not a suite per section.

const SECTION_HEADINGS = [
  "Five steps. Two of them are yours.",
  "A voice for every kind of story.",
  "Chapter 37 remembers chapter 1.",
  "Want to change something? You can change all of it.",
  "Six chapters. One video. Thumbnail included.",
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

test("nav 'Join the beta' links to /beta", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("banner").getByRole("link", { name: "Join the beta" })).toHaveAttribute(
    "href",
    "/beta",
  );
});

test("narrator tabs: click and arrow keys swap the clip and its voice", async ({ page }) => {
  await page.goto("/");
  const panel = page.getByRole("tabpanel");

  // Default is The Riot, on its real Mad Demon clip.
  await expect(panel.locator("video")).toHaveAttribute("src", "/home/narrator-riot.mp4");
  await expect(panel).toContainText("He lists his credentials");

  const descent = page.getByRole("tab", { name: /Descent/ });
  await descent.click();
  await expect(descent).toHaveAttribute("aria-selected", "true");
  await expect(panel.locator("video")).toHaveAttribute("src", "/home/narrator-descent.mp4");
  await expect(panel).toContainText("The room is the evidence.");

  await descent.press("ArrowDown");
  const witness = page.getByRole("tab", { name: /Witness/ });
  await expect(witness).toBeFocused();
  await expect(witness).toHaveAttribute("aria-selected", "true");
  await expect(panel).toContainText("Calm. Notices what everyone else walked past.");
});

test("hero plays the real chapter clip with captions and a sound toggle", async ({ page }) => {
  await page.goto("/");
  const hero = page.locator("#top");
  await expect(hero.locator("video")).toHaveAttribute("src", "/home/hero.mp4");
  await expect(hero).toContainText("The Cliffs of Manjangae.");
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

  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
  );
  expect(overflow).toBe(true);
  expect(errors).toEqual([]);
});
