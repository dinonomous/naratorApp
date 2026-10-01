import { test, expect } from "@playwright/test";

// The release feed doesn't exist in CI (or before the first release), so this also covers the
// fallback: the page must render both installers even when latest.yml can't be fetched.
test("download page links both installers from the stable channel", async ({ page }) => {
  await page.goto("/download");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Download Narrator");
  await expect(page.getByRole("link", { name: "macOS (Apple Silicon)" })).toHaveAttribute(
    "href",
    "https://narrator-dl.dineshwar.me/stable/Narator-mac-arm64.dmg",
  );
  await expect(page.getByRole("link", { name: "Windows (64-bit)" })).toHaveAttribute(
    "href",
    "https://narrator-dl.dineshwar.me/stable/Narator-win-x64.exe",
  );
  await expect(page.getByText("xattr -cr /Applications/Narator.app")).toBeVisible();
});
