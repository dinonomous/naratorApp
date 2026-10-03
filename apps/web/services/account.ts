import { api } from "./api";

export type Me = { email: string; plan: string; role: string };
export type Device = { id: string; name: string; platform: string; lastSeen: string };

export const getMe = () => api("/me");
export const deleteAccount = () => api("/me", { method: "DELETE" });
export const signOutEverywhere = () => api("/me/sign-out-everywhere", { method: "POST" });

export const listDevices = () => api("/devices");
export const removeDevice = (id: string) => api(`/devices/${id}`, { method: "DELETE" });
