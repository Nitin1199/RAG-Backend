export interface EvaluationCase {
  id: string;
  category: "direct" | "multi-service" | "ambiguous" | "unanswerable";
  question: string;
  expectedDocumentIds: string[];
  isAnswerable: boolean;
}

export const evaluationDataset: EvaluationCase[] = [
  {
    id: "eval-001",
    category: "direct",
    question:
      "What is Azure AI Document Intelligence, how does it work, and what are its main capabilities and use cases?",
    expectedDocumentIds: ["azure-document-intelligence"],
    isAnswerable: true,
  },
  {
    id: "eval-002",
    category: "multi-service",
    question:
      "I want to build an intelligent document processing application that extracts information from invoices, identifies the language of the extracted text, and checks whether the content is unsafe. Which Azure services can help me implement this solution?",
    expectedDocumentIds: [
      "azure-document-intelligence",
      "azure-ai-language",
      "azure-content-safety",
    ],
    isAnswerable: true,
  },
  {
    id: "eval-003",
    category: "unanswerable",
    question:
      "How can I configure Azure Kubernetes Service to deploy a highly available microservices application with automatic scaling and rolling deployments?",
    expectedDocumentIds: [],
    isAnswerable: false,
  },
  {
    id: "eval-004",
    category: "direct",
    question:
      "Which Azure AI service can detect languages, identify named entities, detect PII, and perform natural language analysis?",
    expectedDocumentIds: ["azure-ai-language"],
    isAnswerable: true,
  },
  {
    id: "eval-005",
    category: "unanswerable",
    question:
      "Explain how to build a real-time stock market trading application using Node.js, WebSockets, and Redis.",
    expectedDocumentIds: [],
    isAnswerable: false,
  },
  {
    id: "eval-006",
    category: "unanswerable",
    question:
      "How does Azure Kubernetes Service manage container orchestration, node pools, pod scheduling, and horizontal pod autoscaling?",
    expectedDocumentIds: [],
    isAnswerable: false,
  },
];
