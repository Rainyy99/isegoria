// Reads Isegoria shares with other agent sites through its action bridge.
// The three reads return only the published market data, history and
// calibration record that the public pages already show, so they are shared
// with every caller origin. Writes are never shared through the bridge:
// autonomous agent writes go to the intake endpoint when it is live.
import { actionDefinitions } from "../site-actions.js";

export function registerActions(actions) {
  for (const definition of actionDefinitions()) {
    if (definition.effect !== "read") continue;
    actions.register({
      ...definition,
      availability: "bridge",
      callerOrigins: ["*"],
    });
  }
}
