import { SettingsPage } from "@/components/settings/settings-page";

/** /settings, or one of its pages: /settings?section=advanced. */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
	const { section, row } = await searchParams;
	return <SettingsPage section={typeof section === "string" ? section : undefined} row={typeof row === "string" ? row : undefined} />;
}
