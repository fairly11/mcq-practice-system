import questions from "../data/questions.json";
import type { Question } from "../lib/model";
import { requireChatGPTUser } from "./chatgpt-auth";
import PracticeApp from "./practice-app";

export const dynamic = "force-dynamic";

export default async function Home() {
  const user = await requireChatGPTUser("/");
  return <PracticeApp questions={questions as Question[]} userId={user.userId} />;
}
