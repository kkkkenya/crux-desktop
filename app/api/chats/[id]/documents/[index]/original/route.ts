/**
 * ONE SESSION DOCUMENT'S ORIGINAL FILE (context sidebar, 2026-12-06): the PDF
 * or photo the text was read from, so the student sees the real page and its
 * figures in Crux's viewer.
 *
 * GET /api/chats/:id/documents/:index/original → the bytes (application/pdf,
 * image/jpeg, image/png or image/webp). Chosen by the document's place in the
 * record, never by a path from the client, and read only from
 * data/graph/materials/originals (readSessionOriginal). 404 when the document
 * keeps no original or the file is gone.
 */
import { getChat, readSessionOriginal } from "@/src/server";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string; index: string }> }): Promise<Response> {
	const { id, index } = await ctx.params;
	const record = getChat(id);
	if (!record) return Response.json({ error: "Unknown chat" }, { status: 404 });
	const doc = /^\d+$/.test(index) ? record.sourceDocuments?.[Number(index)] : undefined;
	const file = doc ? readSessionOriginal(doc) : null;
	if (!file) return Response.json({ error: "This document has no original file on this computer." }, { status: 404 });
	return new Response(new Uint8Array(file.bytes), { headers: { "content-type": file.type, "cache-control": "no-store" } });
}
