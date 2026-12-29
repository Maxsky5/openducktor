/**
 * The instruction of a transient prompt sample that predicts the next message of the user. The
 * wording comes from T3 Code (MIT), where evals tuned it. A longer, multi-line instruction made
 * the model refuse or try a tool call more often in live checks.
 */
export const NEXT_PROMPT_INSTRUCTION =
  "Predict the human user's next message in their own words, under 20 words. Never mimic automatic notifications. If there's no clear follow-up, reply with nothing. Output only the message. Do not use tools.";
