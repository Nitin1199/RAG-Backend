import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "https://openrouter.ai/api/v1",
  apiKey: process.env.OPENROUTER_API_KEY,
});

async function main() {
  console.log("Sending request to OpenRouter...");

  const response = await client.chat.completions.create({
    model: "openrouter/free",
    messages: [
      {
        role: "system",
        content: "You are a helpful AI assistant.",
      },
      {
        role: "user",
        content: "Explain Azure AI Search in 3 sentences.",
      },
    ],
    max_tokens: 300,
  });

  console.log("\n========== OPENROUTER RESPONSE ==========");
  console.log(response.choices[0]?.message.content);
  console.log("\nModel:", response.model);
  console.log("Usage:", response.usage);
}

main().catch((error) => {
  console.error("OpenRouter request failed:");

  console.error("Status:", error.status);
  console.error("Message:", error.message);
  console.error("Details:", error.error);
});