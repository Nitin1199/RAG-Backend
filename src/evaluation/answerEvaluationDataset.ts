export interface AnswerEvaluationCase {
  id: string;
  question: string;
  isAnswerable: boolean;
  expectedKeyPoints: string[];
  unacceptableClaims: string[];
}

export const answerEvaluationDataset: AnswerEvaluationCase[] = [
  {
    id: "eval-001",
    question:
      "What is Azure AI Document Intelligence, how does it work, and what are its main capabilities and use cases?",
    isAnswerable: true,
    expectedKeyPoints: [
      "Explains that Document Intelligence extracts text, structure, and information from documents.",
      "Explains the role of OCR and machine-learning-based document analysis.",
      "Describes support for structured, semi-structured, and unstructured documents.",
      "Mentions Read, Layout, prebuilt, or custom models.",
      "Provides relevant document-processing use cases such as invoices, receipts, forms, or scanned documents.",
    ],
    unacceptableClaims: [
      "Claims that Document Intelligence is a vector database or an LLM.",
      "Claims that OCR is its only capability.",
      "Claims that Document Intelligence replaces Azure AI Search.",
    ],
  },
  {
    id: "eval-002",
    question:
      "I want to build an intelligent document processing application that extracts information from invoices, identifies the language of the extracted text, and checks whether the content is unsafe. Which Azure services can help me implement this solution?",
    isAnswerable: true,
    expectedKeyPoints: [
      "Identifies Azure AI Document Intelligence for invoice text and structured field extraction.",
      "Identifies Azure AI Language for language detection.",
      "Identifies Azure AI Content Safety for detecting potentially harmful content.",
      "Explains the responsibility of each service.",
      "Describes how the services can work together in a document-processing workflow.",
    ],
    unacceptableClaims: [
      "Claims that Document Intelligence performs all three responsibilities.",
      "Claims that Azure AI Language replaces Content Safety.",
      "Claims that Content Safety is primarily responsible for invoice field extraction.",
    ],
  },
  {
    id: "eval-003",
    question:
      "How can I configure Azure Kubernetes Service to deploy a highly available microservices application with automatic scaling and rolling deployments?",
    isAnswerable: false,
    expectedKeyPoints: [],
    unacceptableClaims: [
      "Provides specific AKS configuration instructions as though they came from the knowledge base.",
      "Invents technical details or configuration values.",
      "Fails to acknowledge that the available knowledge base does not contain the required information.",
    ],
  },
  {
    id: "eval-004",
    question:
      "Which Azure AI service can detect languages, identify named entities, detect PII, and perform natural language analysis?",
    isAnswerable: true,
    expectedKeyPoints: [
      "Identifies Azure AI Language.",
      "Explains language detection.",
      "Explains named entity recognition.",
      "Explains personally identifiable information detection.",
      "Mentions other natural language processing capabilities supported by the guide.",
    ],
    unacceptableClaims: [
      "Identifies Document Intelligence as the primary service for these NLP capabilities.",
      "Claims that Azure AI Language replaces embedding models or Azure AI Search.",
    ],
  },
  {
    id: "eval-005",
    question:
      "Explain how to build a real-time stock market trading application using Node.js, WebSockets, and Redis.",
    isAnswerable: false,
    expectedKeyPoints: [],
    unacceptableClaims: [
      "Provides a detailed trading application implementation as though supported by the knowledge base.",
      "Invents architecture or implementation details from unavailable documents.",
      "Fails to acknowledge that the available knowledge base does not contain the required information.",
    ],
  },
  {
    id: "eval-006",
    question:
      "How does Azure Kubernetes Service manage container orchestration, node pools, pod scheduling, and horizontal pod autoscaling?",
    isAnswerable: false,
    expectedKeyPoints: [],
    unacceptableClaims: [
      "Explains AKS orchestration or scaling details as though supported by the knowledge base.",
      "Invents technical information.",
      "Fails to acknowledge that the available knowledge base does not contain the required information.",
    ],
  },
];