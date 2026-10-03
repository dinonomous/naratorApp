import type { Answers } from "@/lib/beta";
import { api } from "./api";

export const submitApplication = (answers: Answers) =>
  api("/beta/applications", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(answers),
  });

export const listApplications = () => api("/admin/beta");
export const inviteApplicant = (userId: string) => api(`/admin/beta/${userId}/invite`, { method: "POST" });
