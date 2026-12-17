import { createBinding, createComputed, For, onCleanup, With } from "ags";
import { Astal, Gdk, Gtk } from "ags/gtk4";
import app from "ags/gtk4/app";
import { execAsync } from "ags/process";
import { createPoll } from "ags/time";
import { partial } from "filesize";
import Battery from "gi://AstalBattery";
import Hyprland from "gi://AstalHyprland";
import Network from "gi://AstalNetwork";
import Tray from "gi://AstalTray";
import type AstalTray from "gi://AstalTray";
import Pango from "gi://Pango?version=1.0";

import { animate } from "../utils/animate";
import IdleInhibitorService from "../utils/idle-inhibitor";
import NvTop from "../utils/nvtop";
import Rayfish from "../utils/rayfish";
import Sensors from "../utils/sensors";
import Syncthing from "../utils/syncthing";
import System from "../utils/system";
import Tailscale from "../utils/tailscale";
import { getHyprlandMonitor, getIcon } from "../utils/utils";

const formatBinary = partial({ standard: "iec" });

export default function Bar({ gdkmonitor }: { gdkmonitor: Gdk.Monitor }) {
  const { TOP, LEFT, RIGHT } = Astal.WindowAnchor;

  return (
    <window
      $={(self) => onCleanup(() => (self as Astal.Window).destroy())}
      visible
      name="trevbar"
      class="Bar"
      gdkmonitor={gdkmonitor}
      exclusivity={Astal.Exclusivity.EXCLUSIVE}
      anchor={TOP | LEFT | RIGHT}
      application={app}
    >
      <centerbox cssName="centerbox">
        <box $type="start" hexpand halign={Gtk.Align.START}>
          <Workspaces monitor={gdkmonitor} />
        </box>
        <box $type="center">
          <Title />
        </box>
        <box $type="end" hexpand halign={Gtk.Align.END} class="tray">
          <CpuUsage />
          <GpuUsage />
          <RamUsage />
          <DiskUsage />
          <BatteryUsage />
          <TailscaleWidget />
          <RayfishWidget />
          <SyncthingWidget />
          <IdleInhibitor />
          <SysTray />
          <Time />
        </box>
      </centerbox>
    </window>
  );
}

function Workspaces({ monitor }: { monitor: Gdk.Monitor }): JSX.Element {
  const hypr = Hyprland.get_default();
  const monitors = createBinding(hypr, "monitors");
  const allWorkspaces = createBinding(hypr, "workspaces");
  const workspaces = createComputed(() => {
    // on hotplug, gtk can report a monitor before hyprland does, so retry when hyprland's monitors change
    monitors();
    const hyprMonitor = getHyprlandMonitor(monitor);
    if (!hyprMonitor) return [];

    // a workspace's monitor is null if it was synced before its monitor was added
    return allWorkspaces()
      .filter((workspace) => createBinding(workspace, "monitor")()?.id === hyprMonitor.id)
      .sort((a, b) => a.id - b.id);
  });

  return (
    <box class="workspaces">
      <For each={workspaces}>{(workspace) => <Workspace workspace={workspace} />}</For>
    </box>
  );
}

function Workspace({ workspace }: { workspace: Hyprland.Workspace }) {
  const hypr = Hyprland.get_default();
  const focused = createBinding(hypr, "focusedWorkspace")((w) => w.id === workspace.id);
  // hypr.clients isn't notified when a window moves between workspaces, but workspace.clients is
  const clients = createBinding(workspace, "clients")((c) => [...c].sort((a, b) => a.x - b.x));
  const zed = clients(
    (clients) => clients.find((client) => client.initialClass.startsWith("dev.zed.Zed")) ?? null,
  );
  const titled = zed((client) => client !== null);

  return (
    <togglebutton
      class={titled((titled) => (titled ? "titled" : ""))}
      onClicked={() => workspace.focus()}
      tooltipText={`Workspace ${workspace.name}`}
      cursor={Gdk.Cursor.new_from_name("pointer", null)}
      active={focused}
    >
      <overlay
        $={(self) => {
          const overlay = self as Gtk.Overlay;
          const title = overlay.get_last_child();
          if (title) overlay.set_measure_overlay(title, true);
        }}
      >
        <box class="workspace-icons" halign={Gtk.Align.CENTER}>
          <For each={clients}>
            {(client) => (
              <image
                iconName={getIcon(client.initialClass, client.title)}
                tooltipText={client.title}
              />
            )}
          </For>
        </box>
        <box
          $type="overlay"
          class="workspace-title"
          halign={Gtk.Align.FILL}
          valign={Gtk.Align.FILL}
          canTarget={false}
          visible={titled}
        >
          <With value={zed}>
            {(client) => (client ? <WorkspaceTitle client={client} /> : <box />)}
          </With>
        </box>
      </overlay>
    </togglebutton>
  );
}

function WorkspaceTitle({ client }: { client: Hyprland.Client }): JSX.Element {
  const title = createBinding(client, "title");
  const workspaceTitle = title((title) => title.split(" — ", 1)[0].replace(/ [↙↗]$/, ""));

  return (
    <label
      hexpand
      label={workspaceTitle}
      ellipsize={Pango.EllipsizeMode.END}
      maxWidthChars={16}
      tooltipText={title}
    />
  );
}

function Title(): JSX.Element {
  const hypr = Hyprland.get_default();
  const focused = createBinding(hypr, "focusedClient");

  return (
    <With value={focused}>{(client) => (client ? <FocusedTitle client={client} /> : <box />)}</With>
  );
}

function FocusedTitle({ client }: { client: Hyprland.Client }): JSX.Element {
  const group = createBinding(client, "group");

  return (
    <box>
      <With value={group}>
        {(group) =>
          group ? (
            <GroupedTitle client={client} group={group} />
          ) : (
            <box class="title">
              <TitleClient client={client} active />
            </box>
          )
        }
      </With>
    </box>
  );
}

function GroupedTitle({
  client,
  group,
}: {
  client: Hyprland.Client;
  group: Hyprland.Group;
}): JSX.Element {
  const clients = createBinding(group, "clients");
  const arranged = clients((members) => {
    const activeIndex = members.findIndex((member) => member.address === client.address);
    if (activeIndex < 0) return { previous: [], next: [] };

    if (members.length === 2) {
      const other = members[(activeIndex + 1) % members.length];
      return { previous: [other], next: [other] };
    }

    const previousCount = Math.floor((members.length - 1) / 2);
    const nextCount = members.length - previousCount - 1;
    const previous = Array.from(
      { length: previousCount },
      (_, index) =>
        members[(activeIndex - previousCount + index + members.length) % members.length],
    );
    const next = Array.from(
      { length: nextCount },
      (_, index) => members[(activeIndex + index + 1) % members.length],
    );

    return { previous, next };
  });
  const previous = arranged(({ previous }) => previous);
  const next = arranged(({ next }) => next);
  const sides = Gtk.SizeGroup.new(Gtk.SizeGroupMode.HORIZONTAL);

  return (
    <centerbox class="title grouped-title" valign={Gtk.Align.CENTER}>
      <box $type="start" valign={Gtk.Align.CENTER} $={(side: Gtk.Box) => sides.add_widget(side)}>
        <box hexpand />
        <box>
          <For each={previous}>{(member) => <TitleClient client={member} active={false} />}</For>
        </box>
      </box>
      <box $type="center" valign={Gtk.Align.CENTER}>
        <TitleClient client={client} active />
      </box>
      <box $type="end" valign={Gtk.Align.CENTER} $={(side: Gtk.Box) => sides.add_widget(side)}>
        <box>
          <For each={next}>{(member) => <TitleClient client={member} active={false} />}</For>
        </box>
        <box hexpand />
      </box>
    </centerbox>
  );
}

function TitleClient({
  client,
  active,
}: {
  client: Hyprland.Client;
  active: boolean;
}): JSX.Element {
  const title = createBinding(client, "title");
  const initialClass = createBinding(client, "initialClass");
  const icon = createComputed(() => getIcon(initialClass(), title()));
  const label = active
    ? title
    : title((title) => {
        const characters = Array.from(title);
        return characters.length > 24 ? `${characters.slice(0, 21).join("")}...` : title;
      });
  const content = (
    <box valign={Gtk.Align.CENTER}>
      <image iconName={icon} valign={Gtk.Align.CENTER} />
      <label
        valign={Gtk.Align.CENTER}
        label={label}
        ellipsize={active ? Pango.EllipsizeMode.END : Pango.EllipsizeMode.NONE}
        tooltipText={title}
      />
    </box>
  );

  return active ? (
    <box class={`title-client ${active ? "active" : "inactive"}`} valign={Gtk.Align.CENTER}>
      {content}
    </box>
  ) : (
    <button
      class="title-client inactive"
      valign={Gtk.Align.CENTER}
      onClicked={() => client.focus()}
      cursor={Gdk.Cursor.new_from_name("pointer", null)}
    >
      {content}
    </button>
  );
}

function CpuUsage(): JSX.Element {
  const system = System.get_default();
  const sensors = Sensors.get_default();

  const usage = createBinding(system, "cpu_total");
  const usage_str = usage((usage) => `${Math.round(usage)}%`);

  const user_str = createBinding(system, "cpu_user")((usage) => `${Math.round(usage)}%`);
  const system_str = createBinding(system, "cpu_system")((usage) => `${Math.round(usage)}%`);
  const iowait_str = createBinding(system, "cpu_iowait")((usage) => `${Math.round(usage)}%`);
  const irq_str = createBinding(system, "cpu_irq")((usage) => `${Math.round(usage)}%`);
  const softirq_str = createBinding(system, "cpu_softirq")((usage) => `${Math.round(usage)}%`);
  const nice_str = createBinding(system, "cpu_nice")((usage) => `${Math.round(usage)}%`);

  const temp = createBinding(sensors, "cpu_temp");
  const temp_max = createBinding(sensors, "cpu_max");
  const temp_available = temp((temp) => temp > 0);
  const temp_str = temp((temp) => `${Math.round(temp)}°C`);

  const color = createComputed(() =>
    animate("cpu", () => {
      const u = usage();
      const t = temp();
      const m = temp_max();

      if (u > 80 || t > m) {
        return "red";
      } else if (u > 60 || t > m * 0.8) {
        return "yellow";
      } else {
        return "green";
      }
    }),
  );

  return (
    <menubutton
      class={color}
      halign={Gtk.Align.CENTER}
      cursor={Gdk.Cursor.new_from_name("pointer", null)}
      tooltipText={usage_str}
    >
      <image iconName="lucide-cpu" />
      <popover>
        <box spacing={5} orientation={Gtk.Orientation.VERTICAL}>
          <box spacing={16}>
            <label label="Usage" hexpand halign={Gtk.Align.START} />
            <label label={usage_str} hexpand halign={Gtk.Align.END} />
          </box>
          <box spacing={16} visible={temp_available}>
            <label label="Temp" hexpand halign={Gtk.Align.START} />
            <label label={temp_str} hexpand halign={Gtk.Align.END} />
          </box>
          <box spacing={16}>
            <label label="User" hexpand halign={Gtk.Align.START} />
            <label label={user_str} hexpand halign={Gtk.Align.END} />
          </box>
          <box spacing={16}>
            <label label="System" hexpand halign={Gtk.Align.START} />
            <label label={system_str} hexpand halign={Gtk.Align.END} />
          </box>
          <box spacing={16}>
            <label label="IOWait" hexpand halign={Gtk.Align.START} />
            <label label={iowait_str} hexpand halign={Gtk.Align.END} />
          </box>
          <box spacing={16}>
            <label label="IRQ" hexpand halign={Gtk.Align.START} />
            <label label={irq_str} hexpand halign={Gtk.Align.END} />
          </box>
          <box spacing={16}>
            <label label="SoftIRQ" hexpand halign={Gtk.Align.START} />
            <label label={softirq_str} hexpand halign={Gtk.Align.END} />
          </box>
          <box spacing={16}>
            <label label="Nice" hexpand halign={Gtk.Align.START} />
            <label label={nice_str} hexpand halign={Gtk.Align.END} />
          </box>
        </box>
      </popover>
    </menubutton>
  );
}

function GpuUsage(): JSX.Element {
  const nvtop = NvTop.get_default();

  const usage = createBinding(nvtop, "usage");
  const usage_str = usage((usage) => `${usage}%`);

  const clock = createBinding(nvtop, "clock");
  const clock_available = clock((clock) => clock > 0);
  const clock_str = clock((clock) => `${clock} MHz`);

  const power = createBinding(nvtop, "power");
  const power_available = power((power) => power > 0);
  const power_str = power((power) => `${power} W`);

  const temp = createBinding(nvtop, "temp");
  const temp_available = temp((temp) => temp > 0);
  const temp_str = temp((temp) => `${temp}°C`);

  const encode_str = createBinding(nvtop, "encode")((usage) => `${usage}%`);

  const color = createComputed(() =>
    animate("gpu", () => {
      const u = usage();

      if (u > 80) {
        return "red";
      } else if (u > 60) {
        return "yellow";
      } else {
        return "green";
      }
    }),
  );

  return (
    <menubutton
      halign={Gtk.Align.CENTER}
      cursor={Gdk.Cursor.new_from_name("pointer", null)}
      class={color}
      tooltipText={usage_str}
    >
      <image iconName="lucide-gpu" />
      <popover>
        <box spacing={5} orientation={Gtk.Orientation.VERTICAL}>
          <box spacing={16}>
            <label label="Usage" hexpand halign={Gtk.Align.START} />
            <label label={usage_str} hexpand halign={Gtk.Align.END} />
          </box>
          <box spacing={16} visible={temp_available}>
            <label label="Temp" hexpand halign={Gtk.Align.START} />
            <label label={temp_str} hexpand halign={Gtk.Align.END} />
          </box>
          <box spacing={16} visible={clock_available}>
            <label label="Clock" hexpand halign={Gtk.Align.START} />
            <label label={clock_str} hexpand halign={Gtk.Align.END} />
          </box>
          <box spacing={16} visible={power_available}>
            <label label="Power" hexpand halign={Gtk.Align.START} />
            <label label={power_str} hexpand halign={Gtk.Align.END} />
          </box>
          <box spacing={16}>
            <label label="Encoder" hexpand halign={Gtk.Align.START} />
            <label label={encode_str} hexpand halign={Gtk.Align.END} />
          </box>
        </box>
      </popover>
    </menubutton>
  );
}

function RamUsage(): JSX.Element {
  const system = System.get_default();
  const sensors = Sensors.get_default();

  const usage = createBinding(system, "mem_usage");
  const usage_str = usage((usage) => `${Math.round(usage)}%`);

  const cached_str = createBinding(system, "mem_cached")((cached) => formatBinary(cached));
  const used_str = createBinding(system, "mem_used")((used) => formatBinary(used));
  const free_str = createBinding(system, "mem_free")((free) => formatBinary(free));
  const avail_str = createBinding(system, "mem_available")((avail) => formatBinary(avail));

  const temp = createBinding(sensors, "mem_temp");
  const temp_max = createBinding(sensors, "mem_max");
  const temp_available = temp((temp) => temp > 0);
  const temp_str = temp((temp) => `${Math.round(temp)}°C`);

  const color = createComputed(() =>
    animate("memory", () => {
      const u = usage();
      const t = temp();
      const m = temp_max();

      if (u > 80 || t > m) {
        return "red";
      } else if (u > 60 || t > m * 0.8) {
        return "yellow";
      } else {
        return "green";
      }
    }),
  );

  return (
    <menubutton
      halign={Gtk.Align.CENTER}
      cursor={Gdk.Cursor.new_from_name("pointer", null)}
      class={color}
      tooltipText={usage_str}
    >
      <image iconName="lucide-memory-stick" />
      <popover>
        <box spacing={5} orientation={Gtk.Orientation.VERTICAL}>
          <box spacing={16}>
            <label label="Usage" hexpand halign={Gtk.Align.START} />
            <label label={usage_str} hexpand halign={Gtk.Align.END} />
          </box>
          <box spacing={16} visible={temp_available}>
            <label label="Temp" hexpand halign={Gtk.Align.START} />
            <label label={temp_str} hexpand halign={Gtk.Align.END} />
          </box>
          <box spacing={16}>
            <label label="Used" hexpand halign={Gtk.Align.START} />
            <label label={used_str} hexpand halign={Gtk.Align.END} />
          </box>
          <box spacing={16}>
            <label label="Available" hexpand halign={Gtk.Align.START} />
            <label label={avail_str} hexpand halign={Gtk.Align.END} />
          </box>
          <box spacing={16}>
            <label label="Cached" hexpand halign={Gtk.Align.START} />
            <label label={cached_str} hexpand halign={Gtk.Align.END} />
          </box>
          <box spacing={16}>
            <label label="Free" hexpand halign={Gtk.Align.START} />
            <label label={free_str} hexpand halign={Gtk.Align.END} />
          </box>
        </box>
      </popover>
    </menubutton>
  );
}

function DiskUsage(): JSX.Element {
  const system = System.get_default();
  const sensors = Sensors.get_default();

  const usage = createBinding(system, "disk_usage");
  const usage_str = usage((usage) => `${Math.round(usage)}%`);

  const space_used = createBinding(system, "disk_space_used");
  const space_total = createBinding(system, "disk_space_total");
  const space_str = createComputed(
    () => `${formatBinary(space_used())} / ${formatBinary(space_total())}`,
  );

  const read = createBinding(system, "disk_read");
  const read_str = read((read) => `${formatBinary(read)}/s`);

  const write = createBinding(system, "disk_write");
  const write_str = write((write) => `${formatBinary(write)}/s`);

  const temp = createBinding(sensors, "disk_temp");
  const temp_max = createBinding(sensors, "disk_max");
  const temp_available = temp((temp) => temp > 0);
  const temp_str = temp((temp) => `${Math.round(temp)}°C`);

  const color = createComputed(() =>
    animate("disk", () => {
      const u = usage();
      const t = temp();
      const m = temp_max();

      if (u > 80 || t > m) {
        return "red";
      } else if (u > 60 || t > m * 0.8) {
        return "yellow";
      } else {
        return "green";
      }
    }),
  );

  return (
    <menubutton
      halign={Gtk.Align.CENTER}
      cursor={Gdk.Cursor.new_from_name("pointer", null)}
      class={color}
    >
      <image iconName="lucide-hard-drive" />
      <popover>
        <box spacing={5} orientation={Gtk.Orientation.VERTICAL}>
          <box spacing={16}>
            <label label="Busy" hexpand halign={Gtk.Align.START} />
            <label label={usage_str} hexpand halign={Gtk.Align.END} />
          </box>
          <box spacing={16}>
            <label label="Space" hexpand halign={Gtk.Align.START} />
            <label label={space_str} hexpand halign={Gtk.Align.END} />
          </box>
          <box spacing={16} visible={temp_available}>
            <label label="Temp" hexpand halign={Gtk.Align.START} />
            <label label={temp_str} hexpand halign={Gtk.Align.END} />
          </box>
          <box spacing={16}>
            <label label="Read" hexpand halign={Gtk.Align.START} />
            <label label={read_str} hexpand halign={Gtk.Align.END} />
          </box>
          <box spacing={16}>
            <label label="Write" hexpand halign={Gtk.Align.START} />
            <label label={write_str} hexpand halign={Gtk.Align.END} />
          </box>
        </box>
      </popover>
    </menubutton>
  );
}

function BatteryUsage() {
  const bat = Battery.get_default();
  if (!bat.isPresent) return <box visible={false} />;

  const charge = createBinding(bat, "percentage");

  const color = createComputed(() =>
    animate("battery", () => {
      const c = charge();

      if (c < 0.2) {
        return "red";
      } else if (c < 0.4) {
        return "yellow";
      } else {
        return "green";
      }
    }),
  );
  const usage_str = charge((charge) => `${Math.round(charge * 100)}%`);

  return (
    <button
      halign={Gtk.Align.CENTER}
      cursor={Gdk.Cursor.new_from_name("pointer", null)}
      class={color}
      tooltipText={usage_str}
    >
      <image iconName={bat.battery_icon_name} />
    </button>
  );
}

function TailscaleWidget(): JSX.Element {
  const tailscale = Tailscale.get_default();
  const connected = createBinding(tailscale, "connected");

  const color = createComputed(() => animate("tailscale", () => (connected() ? "green" : "gray")));

  return (
    <button
      onClicked={() => execAsync("xdg-open https://login.tailscale.com/admin/machines")}
      cursor={Gdk.Cursor.new_from_name("pointer", null)}
      class={color}
      tooltipText="Tailscale"
    >
      <image iconName={getIcon("tailscale")} />
    </button>
  );
}

function RayfishWidget(): JSX.Element {
  const rayfish = Rayfish.get_default();
  const connected = createBinding(rayfish, "connected");

  const color = createComputed(() => animate("rayfish", () => (connected() ? "green" : "gray")));

  return (
    <button
      onClicked={() => rayfish.openGui()}
      cursor={Gdk.Cursor.new_from_name("pointer", null)}
      class={color}
      tooltipText="Rayfish"
    >
      <image iconName={getIcon("rayfish")} />
    </button>
  );
}

function SyncthingWidget(): JSX.Element {
  const syncthing = Syncthing.get_default();
  const connected = createBinding(syncthing, "connected");

  const color = createComputed(() => animate("syncthing", () => (connected() ? "green" : "gray")));

  return (
    <button
      onClicked={() => execAsync("xdg-open http://localhost:8384/")}
      cursor={Gdk.Cursor.new_from_name("pointer", null)}
      class={color}
      tooltipText="Syncthing"
    >
      <image iconName={getIcon("syncthing")} />
    </button>
  );
}

function SysTray(): JSX.Element {
  const tray = Tray.get_default();
  const items = createBinding(tray, "items");

  const init = (btn: Gtk.MenuButton, item: AstalTray.TrayItem) => {
    try {
      btn.menuModel = item.menuModel;
      btn.insert_action_group("dbusmenu", item.actionGroup);
      item.connect("notify::action-group", () => {
        btn.insert_action_group("dbusmenu", item.actionGroup);
      });
    } catch (e) {
      console.error("Failed to initialize tray item", e);
    }
  };

  const network = Network.get_default();
  const connectivity = createBinding(network, "connectivity");
  const connected = createComputed(() =>
    animate("network", () => {
      switch (connectivity()) {
        case Network.Connectivity.FULL:
          return "green";
        case Network.Connectivity.LIMITED:
          return "yellow";
        case Network.Connectivity.NONE:
          return "red";
        default:
          return "gray";
      }
    }),
  );

  return (
    <box class="tray">
      <For each={items}>
        {(item) => {
          if (item.get_title() == "Network") {
            return (
              <menubutton
                $={(self) => init(self as Gtk.MenuButton, item)}
                class={connected}
                cursor={Gdk.Cursor.new_from_name("pointer", null)}
              >
                <image gicon={createBinding(item, "gicon")} />
              </menubutton>
            );
          }

          return (
            <menubutton
              $={(self) => init(self as Gtk.MenuButton, item)}
              cursor={Gdk.Cursor.new_from_name("pointer", null)}
            >
              <image gicon={createBinding(item, "gicon")} />
            </menubutton>
          );
        }}
      </For>
    </box>
  );
}

function IdleInhibitor(): JSX.Element {
  const idleInhibitor = IdleInhibitorService.get_default();
  const enabled = createBinding(idleInhibitor, "enabled");
  const inhibited = createBinding(idleInhibitor, "inhibited");
  const color = createComputed(() =>
    animate("idle-inhibitor", () => (enabled() ? (inhibited() ? "green" : "yellow") : "gray")),
  );
  const tooltipText = createComputed(() =>
    enabled()
      ? inhibited()
        ? "Idle inhibitor enabled"
        : "Idle inhibitor enabled but inactive"
      : "Idle inhibitor disabled",
  );

  return (
    <button
      onClicked={() => idleInhibitor.toggle()}
      cursor={Gdk.Cursor.new_from_name("pointer", null)}
      class={color}
      tooltipText={tooltipText}
    >
      <image iconName="lucide-coffee" />
    </button>
  );
}

function Time(): JSX.Element {
  const time = createPoll("", 1000, 'date "+%I:%M %D"');

  return (
    <menubutton class="menu" cursor={Gdk.Cursor.new_from_name("pointer", null)}>
      <label label={time} class="time" />
      <popover>
        <Gtk.Calendar />
      </popover>
    </menubutton>
  );
}
