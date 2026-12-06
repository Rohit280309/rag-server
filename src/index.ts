import 'dotenv/config';
import app from "./app.js";
import { warmUpReranker } from "./services/rerank.service.js";

const PORT = process.env.PORT || 5000;

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
  warmUpReranker();
});