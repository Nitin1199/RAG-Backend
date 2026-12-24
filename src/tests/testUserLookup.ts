import { findUserById } from "../services/userRepository";

async function main() {
  const userId = "auth0|6b2bd86e0a6ce81a136cf08b";

  const user = await findUserById(userId);

  if (!user) {
    console.log("User not found");
    return;
  }

  console.log("User retrieved successfully:");
  console.log({
    userId: user.userId,
    businessUnit: user.businessUnit,
    isEmployee: user.isEmployee,
    accessGroups: user.accessGroups,
    isActive: user.isActive,
  });
}

main().catch(console.error);