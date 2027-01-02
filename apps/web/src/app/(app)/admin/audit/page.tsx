import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { AuditLogPanel } from "./AuditLogPanel";

export const metadata = { title: "Audit trail" };
export const dynamic = "force-dynamic";

export default async function AuditLogPage() {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  if (user.role !== "admin") redirect("/");
  return <AuditLogPanel facilityCode={user.facility_code} />;
}
