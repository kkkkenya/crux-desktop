/**
 * THE SESSION'S DOCUMENTS (context sidebar, 2026-12-06): what the session was
 * given, for components/session-context.tsx to list and match the tutor's
 * references against.
 *
 * GET /api/chats/:id/documents → { documents: [{ index, name, title, available }] }
 * (title: the document's first heading or opening words; available: its staged
 * text is still there; original: the kept PDF or solution page, for Crux's
 * viewer, when the record has one). 404 unknown chat.
 */
import { docTitle } from "@/lib/document-refs";
import { getChat, readSessionDocument } from "@/src/server";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
	const { id } = await ctx.params;
	const record = getChat(id);
	if (!record) return Response.json({ error: "Unknown chat" }, { status: 404 });
	const documents = (record.sourceDocuments ?? []).map((doc, index) => {
		const text = readSessionDocument(doc);
		const original = typeof doc.originalPath === "string" && /\.(?:pdf|html?)$/i.test(doc.originalPath) ? doc.originalPath : undefined;
		return { index, name: doc.name, title: text ? docTitle(text) : "", available: text !== null, ...(original ? { original } : {}) };
	});
	return Response.json({ documents });
}
