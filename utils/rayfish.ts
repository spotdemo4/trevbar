import GObject, { getter, register } from "ags/gobject";
import { execAsync, subprocess, type Process } from "ags/process";
import { interval } from "ags/time";

type Status = {
  active: boolean;
  networks: unknown[];
};

@register({ GTypeName: "Rayfish" })
export default class Rayfish extends GObject.Object {
  static instance: Rayfish;

  static get_default() {
    if (!this.instance) this.instance = new Rayfish();

    return this.instance;
  }

  #connected = false;
  #gui: Process | null = null;
  #guiUrl: string | null = null;

  @getter(Boolean)
  get connected() {
    return this.#connected;
  }

  constructor() {
    super();

    interval(5000, async () => {
      let connected = false;
      try {
        // "active" is false in standby (`ray down`), where the daemon still answers
        const status = JSON.parse(await execAsync("ray status --json")) as Status;
        connected = status.active && status.networks.length > 0;
      } catch {
        connected = false;
      }

      if (connected !== this.#connected) {
        this.#connected = connected;
        this.notify("connected");
      }
    });
  }

  // `ray gui` serves until it's killed, so start it once and reuse it
  openGui() {
    if (this.#guiUrl) {
      execAsync(["xdg-open", this.#guiUrl]).catch(console.error);
      return;
    }

    if (this.#gui) return; // still starting

    // the server doesn't exit when its output closes, so stop it when the bar exits
    const gui = subprocess(
      ["setpriv", "--pdeathsig", "TERM", "ray", "gui", "--no-open"],
      (out) => {
        const url = out.match(/https?:\/\/\S+/)?.[0];
        if (!url || this.#gui !== gui) return;

        this.#guiUrl = url;
        execAsync(["xdg-open", url]).catch(console.error);
      },
      (err) => console.error(`ray gui: ${err}`),
    );
    gui.connect("exit", () => {
      if (this.#gui !== gui) return;

      this.#gui = null;
      this.#guiUrl = null;
    });
    this.#gui = gui;
  }
}
