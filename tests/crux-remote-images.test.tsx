/** Audit H1: tutor text must not make the window load anything from another host by itself. */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MessageResponse } from "../components/ai-elements/message.tsx";

const render = (md: string) => renderToStaticMarkup(<MessageResponse mode="static">{md}</MessageResponse>);
// Anything the browser fetches on its own: src/srcset/poster attributes and preload links.
const loads = (html: string) => /(?:\ssrc|\ssrcset|\sposter)="(?:https?:)?\/\//i.test(html) || /<link[^>]+href="https?:/i.test(html);

it("remote images in tutor text are not loaded; the link is shown instead", () => {
	for (const md of [
		"![a](https://evil.example/x.png?d=secret)",
		"![a][r]\n\n[r]: http://evil.example/x.png",
		'<img src="https://evil.example/x.png">',
		'<picture><source srcset="https://evil.example/x.png 1x"><img src="/api/a.png"></picture>',
	]) {
		const html = render(md);
		assert.equal(loads(html), false, `${md} => ${html}`);
	}
	const html = render("![my graph](https://evil.example/x.png?d=secret)");
	assert.match(html, /<a [^>]*href="https:\/\/evil\.example\/x\.png\?d=secret"/);
	assert.match(html, /Picture not loaded/);
});

it("images from the app's own routes and relative paths still show", () => {
	assert.match(render("![r](/api/chats/1/x.png)"), /<img [^>]*src="\/api\/chats\/1\/x\.png"/);
});

it("a diagram that would fetch a picture is not drawn", () => {
	for (const chart of [
		"graph TD\n A[\"<img src='https://evil.example/x.png'>\"]",
		'graph TD\n A@{ img: "https://evil.example/x.png" }',
		'%%{init: {"themeCSS": ".node{background:url(https://evil.example/c.png)}"}}%%\ngraph TD\n A',
	]) {
		const html = render("```mermaid\n" + chart + "\n```");
		assert.ok(html.includes('data-testid="md-mermaid-blocked"'), chart);
		assert.equal(loads(html), false, chart);
	}
	assert.ok(!render("```mermaid\ngraph TD\n A-->B\n```").includes("md-mermaid-blocked"));
});
