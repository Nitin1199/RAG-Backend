import type { UserRole } from "./userProfile";

export interface UserContext {
  userId: string;
  businessUnit: string;
  isEmployee: boolean;
  accessGroups: string[];
}

// The signed-in user as loaded from Cosmos DB. Kept separate from UserContext
// so that RAG code depends only on the attributes used for search filtering.
export interface AuthenticatedUser extends UserContext {
  roles: UserRole[];
  // For display only, never for authorization.
  name: string;
  email: string;
}
