import { createAuthClient } from "better-auth/react";
import { emailOTPClient } from "better-auth/client/plugins";
import { oauthProviderClient } from "@better-auth/oauth-provider/client";

// oauthProviderClient attaches a signed `oauth_query` to every auth call, which resumes /oauth2/authorize after sign-in.
export const authClient = createAuthClient({
  baseURL: process.env.NEXT_PUBLIC_API_URL,
  plugins: [oauthProviderClient(), emailOTPClient()],
  fetchOptions: { credentials: "include" },
});
