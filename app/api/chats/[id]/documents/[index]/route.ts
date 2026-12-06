/**
 * ONE SESSION DOCUMENT'S TEXT (context sidebar, 2026-12-06).
 *
 * GET /api/chats/:id/documents/:index → { name, text }. The document is chosen
 * by its place in the record's sourceDocuments, never by a path from the
 * client; the text is read from data/graph/materials only
 * (readSessionDocument). 404 unknown chat, document or missing file.
 */
import { getChat, readSessionDocument } from "@/src/server";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string; index: string }> }): Promise<Response> {
	const { id, index } = await ctx.params;
	const record = getChat(id);
	if (!record) return Response.json({ error: "Unknown chat" }, { status: 404 });
	const doc = /^\d+$/.test(index) ? record.sourceDocuments?.[Number(index)] : undefined;
	if (!doc) return Response.json({ error: "Unknown document" }, { status: 404 });
	const text = readSessionDocument(doc);
	if (text === null) return Response.json({ error: "This document's text is no longer on this computer." }, { status: 404 });
	return Response.json({ name: doc.name, text });
}
