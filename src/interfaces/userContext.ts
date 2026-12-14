export interface UserContext {
  userId: string;
  businessUnit: string;
  isEmployee: boolean;
  accessGroups: string[];
}