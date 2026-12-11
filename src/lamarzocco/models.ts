export type MachineModel = "micra" | "mini" | "mini-r";
export const MODEL_LABELS = { micra: "Linea Micra", mini: "Linea Mini", "mini-r": "Linea Mini R" } as const;
export const COLOURS = ["cream", "black", "white", "red", "blue", "satin", "grey", "brushed", "stainless", "light-blue", "yellow"] as const;
export type MachineColour = typeof COLOURS[number];
export const COLOUR_LABELS = {
  cream: "Cream", black: "Black", white: "White", red: "Red", blue: "Blue (2026)",
  satin: "Satin metal", grey: "Grey", brushed: "Brushed stainless",
  stainless: "Stainless steel", "light-blue": "Light blue", yellow: "Yellow",
} as const;
export const MODEL_COLOURS = {
  micra: ["cream", "black", "white", "red", "blue", "satin", "brushed"],
  mini: ["stainless", "black", "white", "red", "light-blue", "yellow"],
  "mini-r": ["cream", "black", "white", "red", "blue", "grey", "brushed"],
} as const;
export function detectModel(choice: "auto" | MachineModel | undefined, deviceModel?: string | null): MachineModel {
  if (choice === "micra" || choice === "mini" || choice === "mini-r") return choice;
  const normalized = deviceModel?.toLowerCase().replace(/[_-]+/g, " ").trim() ?? "";
  if (/mini\s*r\b/.test(normalized)) return "mini-r";
  return normalized.includes("mini") ? "mini" : "micra";
}
export function supportsColour(model: MachineModel, colour: string): colour is MachineColour {
  return (MODEL_COLOURS[model] as readonly string[]).includes(colour);
}

/** Saved generic finishes resolve to an available finish when model metadata arrives. */
export function defaultColour(model: MachineModel): MachineColour {
  return model === "mini" ? "stainless" : "cream";
}
export function resolveColour(model: MachineModel, colour?: string): MachineColour {
  return colour && supportsColour(model, colour) ? colour : defaultColour(model);
}
