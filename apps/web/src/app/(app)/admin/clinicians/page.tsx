import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { ClinicianAdminPanel } from "./ClinicianAdminPanel";

export const metadata = { title: "Clinicians" };
export const dynamic = "force-dynamic";

export default async function CliniciansAdminPage() {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  if (user.role !== "admin") redirect("/");
  return <ClinicianAdminPanel currentUserId={user.id} facilityCode={user.facility_code} />;
}
