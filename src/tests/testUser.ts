import type { UserContext } from "../interfaces/userContext";
import { searchDocuments } from "../services/vectorSearchService";


const testUser: UserContext = {
  userId: "user-001",
  businessUnit: "Engineering",
  isEmployee: true,
  accessGroups: [
    "engineering-team",
    "ai-project",
  ],
};

const results = await searchDocuments(
  "What is Azure AI Search?",
  testUser,
  3
);

console.log(results);