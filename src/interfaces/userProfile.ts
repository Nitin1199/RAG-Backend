
export type UserRole = "user" | "admin";

export interface UserProfile {
  id: string;
  userId: string;

  email: string;
  name: string;

  businessUnit: string;
  isEmployee: boolean;
  accessGroups: string[];
  roles: UserRole[];

  isActive: boolean;

  createdAt: string;
  updatedAt: string;
}
