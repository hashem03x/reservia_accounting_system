import { test } from "node:test";
import assert from "node:assert/strict";

const { classifyImageSrc, extractRtfImages, inlineWordImages, rtfImageToDataUrl, uploadFileName, isImageOnlyHtml } = await import("./pastedImages.ts");

// A 1x1 PNG, as Word writes it into the clipboard's RTF (hex, wrapped across lines).
const PNG_HEX = "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a5f9d6a30000000049454e44ae426082";
const wrapHex = (hex: string) => hex.replace(/(.{40})/g, "$1\r\n");
const rtfPict = (blip: string, hex: string, tag: number) =>
  `{\\*\\shppict{\\pict{\\*\\picprop}\\picscalex100\\picscaley100\\picw26\\pich26\\picwgoal15\\pichgoal15\\${blip}\\bliptag${tag}{\\*\\blipuid 0123456789abcdef0123456789abcdef}${wrapHex(hex)}}}`;
const nonShp = `{\\nonshppict{\\pict\\picscalex100\\picw26\\pich26\\wmetafile8\\bliptag-99 0100090000035e0000000000}}`;

test("classifyImageSrc: public URLs are kept, data:/blob: are uploaded, everything else cannot be kept", () => {
  assert.equal(classifyImageSrc("https://res.cloudinary.com/x/image/upload/v1/a.png"), "persistent");
  assert.equal(classifyImageSrc("/media/a.png"), "persistent");
  assert.equal(classifyImageSrc("http://localhost:5055/website-media/a.png"), "persistent");
  assert.equal(classifyImageSrc("data:image/png;base64,iVBORw0KGgo="), "upload");
  assert.equal(classifyImageSrc("data:image/jpeg;base64,/9j/4AAQ"), "upload");
  assert.equal(classifyImageSrc("blob:https://portal.example/1234-5678"), "upload");
  assert.equal(classifyImageSrc("file:///C:/Users/u/AppData/Local/Temp/msohtmlclip1/01/clip_image002.png"), "unusable");
  assert.equal(classifyImageSrc("http://example.com/a.png"), "unusable");
  assert.equal(classifyImageSrc("//cdn.example.com/a.png"), "unusable");
  assert.equal(classifyImageSrc("data:image/svg+xml;base64,PHN2Zz4="), "unusable", "inline SVG is never uploaded from a paste");
  assert.equal(classifyImageSrc(""), "unusable");
});

test("extractRtfImages: PNG and JPEG pictures in document order; WMF fallbacks are skipped", () => {
  const rtf = `{\\rtf1\\ansi Intro ${rtfPict("pngblip", PNG_HEX, 1)}${nonShp} middle ${rtfPict("jpegblip", "ffd8ffe000104a46494600010100000100010000ffd9", 2)} end}`;
  const imgs = extractRtfImages(rtf);
  assert.equal(imgs.length, 2);
  assert.equal(imgs[0].type, "image/png");
  assert.equal(imgs[0].hex, PNG_HEX);
  assert.equal(imgs[1].type, "image/jpeg");
  assert.ok(rtfImageToDataUrl(imgs[0]).startsWith("data:image/png;base64,iVBORw0KGgo"));
  assert.deepEqual(extractRtfImages(""), []);
  assert.deepEqual(extractRtfImages(null), []);
});

test("inlineWordImages: Word's file:/// image paths become the RTF pictures, in order, quoted or not", () => {
  const html = `<p>a</p><img width=602 height=339 src="file:///C:/Users/u/clip_image002.png" v:shapes="Picture_x0020_1"><p>b</p><img src=file:///C:/Users/u/clip_image004.png alt="second">`;
  const rtf = `{\\rtf1 ${rtfPict("pngblip", PNG_HEX, 1)} x ${rtfPict("pngblip", PNG_HEX, 2)}}`;
  const out = inlineWordImages(html, rtf);
  assert.equal(out.replaced, 2);
  assert.equal(out.unresolved, 0);
  assert.ok(!out.html.includes("file:"));
  assert.equal((out.html.match(/src="data:image\/png;base64,/g) || []).length, 2);
  assert.ok(out.html.includes('alt="second"') && out.html.indexOf("<p>b</p>") > 0);
});

test("inlineWordImages: when the picture count does not match, nothing is guessed - all are reported unresolved", () => {
  const html = `<img src="file:///a.png"><img src="file:///b.png">`;
  const out = inlineWordImages(html, `{\\rtf1 ${rtfPict("pngblip", PNG_HEX, 1)}}`);
  assert.equal(out.replaced, 0);
  assert.equal(out.unresolved, 2);
  assert.equal(out.html, html);
  assert.deepEqual(inlineWordImages("<p>no images</p>", ""), { html: "<p>no images</p>", replaced: 0, unresolved: 0 });
});

test("uploadFileName / isImageOnlyHtml", () => {
  assert.match(uploadFileName("image/jpeg", 0), /^blog-image-\d+-0\.jpg$/);
  assert.match(uploadFileName("image/png", 3), /\.png$/);
  assert.match(uploadFileName("application/octet-stream", 1), /\.png$/);
  assert.equal(isImageOnlyHtml('<meta charset="utf-8"><img src="https://a.com/x.png">'), true);
  assert.equal(isImageOnlyHtml(""), true);
  assert.equal(isImageOnlyHtml("<p>Text <img src=x></p>"), false);
});
