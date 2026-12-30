// Command-line options of the evaluation scripts. Free of configuration, so
// that a wrong argument stops before any client exists.
import { CORPORA, type CorpusName } from "./corpus";

// Each pass pays for one embedding and one semantic query per case.
export const MAX_REPEATS = 5;

export interface Options {
  act: boolean;
  corpus: CorpusName;
  repeat: number;
}

// `actFlag` is what turns a dry run into a real one.
export function parseOptions(
  args: string[],
  actFlag: "--live" | "--apply",
): Options {
  const options: Options = { act: false, corpus: "baseline", repeat: 1 };
  const usage = `Arguments: ${actFlag}, --corpus ${Object.keys(CORPORA).join("|")}` +
    (actFlag === "--live" ? `, --repeat 1-${MAX_REPEATS}` : "");

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];

    if (arg === actFlag) {
      options.act = true;
    } else if (arg === "--corpus" && Object.hasOwn(CORPORA, args[i + 1] ?? "")) {
      options.corpus = args[++i] as CorpusName;
    } else if (arg === "--repeat" && actFlag === "--live") {
      const repeat = Number(args[++i]);

      if (!Number.isInteger(repeat) || repeat < 1 || repeat > MAX_REPEATS) {
        throw new Error(usage);
      }

      options.repeat = repeat;
    } else {
      throw new Error(usage);
    }
  }

  return options;
}
