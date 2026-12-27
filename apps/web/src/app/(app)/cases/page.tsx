import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { listCasesForUser } from "@/lib/cases";
import { CasesExplorer } from "./CasesExplorer";

export const metadata = { title: "Cases" };
export const dynamic = "force-dynamic";

export default async function CasesPage() {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  const cases = await listCasesForUser(user, 200);
  return <CasesExplorer cases={cases} facilityCode={user.facility_code} />;
}
