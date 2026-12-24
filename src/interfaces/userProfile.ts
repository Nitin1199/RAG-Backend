
export interface UserProfile {
  id: string;
  userId: string;

  email: string;
  name: string;

  businessUnit: string;
  isEmployee: boolean;
  accessGroups: string[];

  isActive: boolean;

  createdAt: string;
  updatedAt: string;
}
