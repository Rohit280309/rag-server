import 'dotenv/config';
import app from "./app.js";
import { warmUpReranker } from "./services/rerank.service.js";
import { warmUpSemanticCache } from "./services/semanticCache.service.js";

const PORT = process.env.PORT || 5000;

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
  warmUpReranker();
  warmUpSemanticCache();
});