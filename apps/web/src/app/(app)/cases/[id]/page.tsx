import { notFound, redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { getCaseForUser } from "@/lib/cases";
import { shortCaseId } from "@/lib/clinical";
import { ReviewWorkspace } from "./ReviewWorkspace";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return { title: `Case ${shortCaseId(id)}` };
}

export default async function CaseReviewPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  const { id } = await params;
  const caseRow = await getCaseForUser(id, user);
  if (!caseRow) notFound();
  return <ReviewWorkspace initialCase={caseRow} user={user} />;
}
