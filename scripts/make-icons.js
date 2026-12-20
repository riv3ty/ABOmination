// App-Icons erzeugen (SVG → PNG über Chrome): node scripts/make-icons.js
// Ergebnis liegt in web/public/icons/ und wird eingecheckt; nur bei Designänderungen neu ausführen.
import puppeteer from "puppeteer-core";
import fs from "node:fs";
import path from "node:path";

const OUT = path.resolve(import.meta.dirname, "../web/public/icons");
const CHROME = process.env.CHROME_PATH || [
  "C:/Program Files/Google/Chrome/Application/chrome.exe", "/usr/bin/google-chrome", "/usr/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
].find(p => fs.existsSync(p));

const icon = fs.readFileSync(path.resolve(OUT, "../../src/brand-icon.svg"), "utf8");
const onCream = (size) => {
  const offset = (512 - size) / 2;
  const inner = icon.replace(/<svg [^>]+viewBox="([^"]+)"[^>]*>/,
    `<svg x="${offset}" y="${offset}" width="${size}" height="${size}" viewBox="$1">`);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect width="512" height="512" fill="#F7F5EF"/>${inner}</svg>`;
};
// Die Bildmarke bleibt beim Maskable-Icon im mittleren Kreis (Radius 40 %).
const VARIANTS = { normal: icon, maskable: onCream(368), apple: onCream(452) };
const FILES = [
  ["icon-192.png", "normal", 192], ["icon-512.png", "normal", 512],
  ["maskable-512.png", "maskable", 512], ["maskable-192.png", "maskable", 192],
  ["apple-touch-icon.png", "apple", 180], ["favicon-32.png", "normal", 32]
];

fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, "icon.svg"), VARIANTS.normal);
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: process.env.CI ? ["--no-sandbox"] : [] });
try {
  const page = await browser.newPage();
  for (const [name, variant, size] of FILES) {
    await page.setViewport({ width: size, height: size });
    const sized = VARIANTS[variant].replace(/<svg([^>]*?)>/, (_match, attrs) =>
      `<svg ${attrs.replace(/ (width|height)="[^"]*"/g, "")} width="${size}" height="${size}">`);
    await page.setContent(`<html><body style="margin:0;background:transparent">${sized}</body></html>`);
    await page.screenshot({ path: path.join(OUT, name), omitBackground: true });
    console.log("erzeugt:", name);
  }
} finally {
  await browser.close();
}
