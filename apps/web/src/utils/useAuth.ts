import { signIn, signUp, signOut, authClient } from "@/lib/auth-client";

export default function useAuth() {
  return {
    signInWithCredentials: async (credentials: any) => {
      const { data, error } = await signIn.email({ 
        email: credentials.email, 
        password: credentials.password,
        fetchOptions: {
          onSuccess: () => {
            if (credentials.redirect && typeof window !== "undefined") {
              window.location.href = credentials.callbackUrl || "/";
            }
          }
        }
      });
      if (error) {
        const msg = String(error.message || "");
        const lower = msg.toLowerCase();
        if (
          (error as any).code === "SERVICE_UNAVAILABLE" ||
          (error as any).status === 503 ||
          (error as any).status >= 500 ||
          lower.includes("temporarily reconnecting") ||
          lower.includes("exceeded the quota") ||
          lower.includes("service_unavailable") ||
          lower.includes("failed to fetch")
        ) {
          throw new Error("SERVICE_UNAVAILABLE");
        }
        throw new Error(error.message || "CredentialsSignin");
      }
      return data;
    },
    signUpWithCredentials: async (credentials: any) => {
      const { data, error } = await signUp.email({ 
        email: credentials.email, 
        password: credentials.password, 
        name: credentials.name,
        fetchOptions: {
          onSuccess: () => {
            if (credentials.redirect && typeof window !== "undefined") {
              window.location.href = credentials.callbackUrl || "/";
            }
          }
        }
      });
      if (error) {
        const msg = String(error.message || "");
        const lower = msg.toLowerCase();
        if (
          (error as any).code === "SERVICE_UNAVAILABLE" ||
          (error as any).status === 503 ||
          (error as any).status >= 500 ||
          lower.includes("temporarily reconnecting") ||
          lower.includes("exceeded the quota") ||
          lower.includes("service_unavailable") ||
          lower.includes("failed to fetch")
        ) {
          throw new Error("SERVICE_UNAVAILABLE");
        }
        throw new Error(error.message || "EmailCreateAccount");
      }
      
      return data;
    },
    signOut: async (options?: any) => {
      return await signOut({
        fetchOptions: {
          onSuccess: options?.callbackUrl ? () => {
             if (options.redirect && typeof window !== "undefined") {
               window.location.href = options.callbackUrl;
             }
          } : undefined
        }
      });
    }
  };
}
