import GObject, { getter, register } from "ags/gobject";
import { interval } from "ags/time";
import Gio from "gi://Gio?version=2.0";
import GLib from "gi://GLib?version=2.0";
import GTop from "gi://GTop?version=2.0";

/** Mount point whose disks and free space are reported */
const DISK_MOUNT = "/";
/** Disk statistics always count 512 byte sectors, whatever the device's real sector size */
const SECTOR_SIZE = 512;
/** Weight of the newest sample in the moving average of disk busy time */
const DISK_BUSY_SMOOTHING = 0.5;
/** Block devices that are virtual or removable drives rather than disks */
const NON_DISK = /^(loop|ram|zram|dm-|md|nbd|sr|fd)/;

type DiskStat = {
  readSectors: number;
  writeSectors: number;
  /** Milliseconds the device had I/O in flight */
  ioTicks: number;
};

function readText(path: string): string | null {
  try {
    const [ok, contents] = GLib.file_get_contents(path);
    return ok ? new TextDecoder().decode(contents) : null;
  } catch {
    return null;
  }
}

function listDir(path: string): string[] {
  try {
    const children = Gio.File.new_for_path(path).enumerate_children(
      "standard::name",
      Gio.FileQueryInfoFlags.NONE,
      null,
    );
    const names: string[] = [];
    for (let info = children.next_file(null); info; info = children.next_file(null)) {
      names.push(info.get_name());
    }
    children.close(null);
    return names;
  } catch {
    return [];
  }
}

/** Returns the components of the sysfs path a block device symlink points to */
function sysfsPath(link: string): string[] {
  try {
    return GLib.file_read_link(link).split("/");
  } catch {
    return [];
  }
}

/** Returns the "major:minor" device number of the filesystem mounted at `mount` */
function mountDevice(mount: string): string | null {
  const entry = readText("/proc/self/mountinfo")
    ?.split("\n")
    .map((line) => line.split(" "))
    .findLast((fields) => fields[4] === mount); // the last mount on a path hides the others
  if (!entry) return null;

  // On btrfs and similar the device number is anonymous, so ask the source's device node instead
  const source = entry[entry.indexOf("-", 6) + 2];
  if (source?.startsWith("/dev/")) {
    try {
      const rdev = Gio.File.new_for_path(source)
        .query_info("unix::rdev", Gio.FileQueryInfoFlags.NONE, null)
        .get_attribute_uint32("unix::rdev");
      if (rdev) return `${(rdev >>> 8) & 0xfff}:${(rdev & 0xff) | ((rdev >>> 12) & 0xfff00)}`;
    } catch {
      // fall back to the device number in mountinfo
    }
  }

  return entry[2];
}

/** Resolves a block device to the physical disks it is stored on */
function physicalDisks(name: string): string[] {
  // Virtual devices such as dm-crypt, LVM and md list the devices they are built on
  const slaves = listDir(`/sys/class/block/${name}/slaves`);
  if (slaves.length > 0) return slaves.flatMap(physicalDisks);

  // A partition's parent directory in sysfs is its disk
  if (GLib.file_test(`/sys/class/block/${name}/partition`, GLib.FileTest.EXISTS)) {
    const parent = sysfsPath(`/sys/class/block/${name}`).at(-2);
    if (parent) return [parent];
  }

  return [name];
}

/** Returns the physical disks behind `mount`, or every disk if they cannot be found */
function mountDisks(mount: string): string[] {
  const device = mountDevice(mount);
  const name = device ? sysfsPath(`/sys/dev/block/${device}`).at(-1) : undefined;
  if (name) return [...new Set(physicalDisks(name))];

  return listDir("/sys/block").filter((name) => !NON_DISK.test(name));
}

function readDiskStat(name: string): DiskStat | null {
  const fields = readText(`/sys/class/block/${name}/stat`)?.trim().split(/\s+/).map(Number);
  if (!fields || fields.length < 10) return null;

  return { readSectors: fields[2], writeSectors: fields[6], ioTicks: fields[9] };
}

@register({ GTypeName: "System" })
export default class System extends GObject.Object {
  static instance: System;
  static cpu: GTop.glibtop_cpu;
  static memory: GTop.glibtop_mem;
  static fsusage: GTop.glibtop_fsusage;

  static get_default() {
    if (!this.instance) this.instance = new System();

    return this.instance;
  }

  #cpuUser = 0;
  @getter(Number)
  get cpu_user() {
    return this.#cpuUser;
  }
  #cpuSystem = 0;
  @getter(Number)
  get cpu_system() {
    return this.#cpuSystem;
  }
  #cpuIOWait = 0;
  @getter(Number)
  get cpu_iowait() {
    return this.#cpuIOWait;
  }
  #cpuIrq = 0;
  @getter(Number)
  get cpu_irq() {
    return this.#cpuIrq;
  }
  #cpuSoftIrq = 0;
  @getter(Number)
  get cpu_softirq() {
    return this.#cpuSoftIrq;
  }
  #cpuNice = 0;
  @getter(Number)
  get cpu_nice() {
    return this.#cpuNice;
  }
  #cpuTotal = 0;
  @getter(Number)
  get cpu_total() {
    return this.#cpuTotal;
  }

  #memCached = 0;
  @getter(Number)
  get mem_cached() {
    return this.#memCached;
  }
  #memUsed = 0;
  @getter(Number)
  get mem_used() {
    return this.#memUsed;
  }
  #memFree = 0;
  @getter(Number)
  get mem_free() {
    return this.#memFree;
  }
  #memAvailable = 0;
  @getter(Number)
  get mem_available() {
    return this.#memAvailable;
  }
  #memUsage = 0;
  @getter(Number)
  get mem_usage() {
    return this.#memUsage;
  }

  #diskRead = 0;
  @getter(Number)
  get disk_read() {
    return this.#diskRead;
  }
  #diskWrite = 0;
  @getter(Number)
  get disk_write() {
    return this.#diskWrite;
  }
  #diskUsage = 0;
  @getter(Number)
  get disk_usage() {
    return this.#diskUsage;
  }
  #diskSpaceUsed = 0;
  @getter(Number)
  get disk_space_used() {
    return this.#diskSpaceUsed;
  }
  #diskSpaceTotal = 0;
  @getter(Number)
  get disk_space_total() {
    return this.#diskSpaceTotal;
  }
  #diskSpaceUsage = 0;
  @getter(Number)
  get disk_space_usage() {
    return this.#diskSpaceUsage;
  }

  constructor() {
    super();

    if (!System.cpu) System.cpu = new GTop.glibtop_cpu();
    if (!System.memory) System.memory = new GTop.glibtop_mem();
    if (!System.fsusage) System.fsusage = new GTop.glibtop_fsusage();

    // Calculate CPU usage
    let prevUser = 0;
    let prevSystem = 0;
    let prevIOWait = 0;
    let prevIrq = 0;
    let prevSoftIrq = 0;
    let prevNice = 0;
    let prevIdle = 0;
    let prevTotal = 0;

    interval(2000, () => {
      GTop.glibtop_get_cpu(System.cpu);
      const first = prevTotal === 0;

      const userDelta = System.cpu.user - prevUser;
      const systemDelta = System.cpu.sys - prevSystem;
      const ioWaitDelta = System.cpu.iowait - prevIOWait;
      const irqDelta = System.cpu.irq - prevIrq;
      const softIrqDelta = System.cpu.softirq - prevSoftIrq;
      const niceDelta = System.cpu.nice - prevNice;
      const idleDelta = System.cpu.idle - prevIdle;
      const totalDelta = System.cpu.total - prevTotal;

      prevUser = System.cpu.user;
      prevSystem = System.cpu.sys;
      prevIOWait = System.cpu.iowait;
      prevIrq = System.cpu.irq;
      prevSoftIrq = System.cpu.softirq;
      prevNice = System.cpu.nice;
      prevIdle = System.cpu.idle;
      prevTotal = System.cpu.total;

      // The first run only records a baseline, as it comes right after startup
      if (first || totalDelta <= 0) return;

      const userUsage = (userDelta / totalDelta) * 100;
      const systemUsage = (systemDelta / totalDelta) * 100;
      const ioWaitUsage = (ioWaitDelta / totalDelta) * 100;
      const irqUsage = (irqDelta / totalDelta) * 100;
      const softIrqUsage = (softIrqDelta / totalDelta) * 100;
      const niceUsage = (niceDelta / totalDelta) * 100;
      const idleUsage = (idleDelta / totalDelta) * 100;

      if (userUsage !== this.#cpuUser) {
        this.#cpuUser = userUsage;
        this.notify("cpu_user");
      }

      if (systemUsage !== this.#cpuSystem) {
        this.#cpuSystem = systemUsage;
        this.notify("cpu_system");
      }

      if (ioWaitUsage !== this.#cpuIOWait) {
        this.#cpuIOWait = ioWaitUsage;
        this.notify("cpu_iowait");
      }

      if (irqUsage !== this.#cpuIrq) {
        this.#cpuIrq = irqUsage;
        this.notify("cpu_irq");
      }

      if (softIrqUsage !== this.#cpuSoftIrq) {
        this.#cpuSoftIrq = softIrqUsage;
        this.notify("cpu_softirq");
      }

      if (niceUsage !== this.#cpuNice) {
        this.#cpuNice = niceUsage;
        this.notify("cpu_nice");
      }

      const total = 100 - idleUsage;
      if (total !== this.#cpuTotal) {
        this.#cpuTotal = total;
        this.notify("cpu_total");
      }
    });

    // Calculate memory usage
    interval(2000, () => {
      GTop.glibtop_get_mem(System.memory);

      if (System.memory.cached !== this.#memCached) {
        this.#memCached = System.memory.cached;
        this.notify("mem_cached");
      }

      if (System.memory.used !== this.#memUsed) {
        this.#memUsed = System.memory.used;
        this.notify("mem_used");
      }

      if (System.memory.free !== this.#memFree) {
        this.#memFree = System.memory.free;
        this.notify("mem_free");
      }

      const available = System.memory.free + System.memory.cached;
      if (available !== this.#memAvailable) {
        this.#memAvailable = available;
        this.notify("mem_available");
      }

      const usage = 100 - (available / System.memory.total) * 100;
      if (usage !== this.#memUsage) {
        this.#memUsage = usage;
        this.notify("mem_usage");
      }
    });

    // Calculate disk throughput and busy time
    const disks = mountDisks(DISK_MOUNT);
    console.debug("Disks:", disks.join(", "));
    let prev: { time: number; stats: Map<string, DiskStat | null> } | null = null;

    interval(2000, () => {
      const time = GLib.get_monotonic_time();
      const stats = new Map(disks.map((disk) => [disk, readDiskStat(disk)]));

      // The first run only records a baseline, as it comes right after startup
      const last = prev;
      prev = { time, stats };
      if (!last) return;

      const elapsedMs = (time - last.time) / 1000;
      if (elapsedMs <= 0) return;

      let readSectors = 0;
      let writeSectors = 0;
      let busiest = 0;
      for (const [disk, stat] of stats) {
        const before = last.stats.get(disk);
        if (!stat || !before) continue;

        // Counters restart when a device is replaced, so ignore deltas that go backwards
        readSectors += Math.max(0, stat.readSectors - before.readSectors);
        writeSectors += Math.max(0, stat.writeSectors - before.writeSectors);
        busiest = Math.max(busiest, Math.max(0, stat.ioTicks - before.ioTicks) / elapsedMs);
      }

      const readBPS = (readSectors * SECTOR_SIZE) / (elapsedMs / 1000);
      if (readBPS !== this.#diskRead) {
        this.#diskRead = readBPS;
        this.notify("disk_read");
      }

      const writeBPS = (writeSectors * SECTOR_SIZE) / (elapsedMs / 1000);
      if (writeBPS !== this.#diskWrite) {
        this.#diskWrite = writeBPS;
        this.notify("disk_write");
      }

      // Share of time the busiest disk had I/O in flight, like %util in iostat
      const busy = Math.min(busiest, 1) * 100;
      const usage = this.#diskUsage + (busy - this.#diskUsage) * DISK_BUSY_SMOOTHING;
      if (usage !== this.#diskUsage) {
        this.#diskUsage = usage;
        this.notify("disk_usage");
      }
    });

    // Calculate disk space
    interval(10000, () => {
      GTop.glibtop_get_fsusage(System.fsusage, DISK_MOUNT);
      const { blocks, bfree, bavail, block_size } = System.fsusage;

      const used = (blocks - bfree) * block_size;
      if (used !== this.#diskSpaceUsed) {
        this.#diskSpaceUsed = used;
        this.notify("disk_space_used");
      }

      const total = blocks * block_size;
      if (total !== this.#diskSpaceTotal) {
        this.#diskSpaceTotal = total;
        this.notify("disk_space_total");
      }

      // Space reserved for root counts as unavailable, matching the Use% column in df
      const available = bavail * block_size;
      const usage = used + available > 0 ? (used / (used + available)) * 100 : 0;
      if (usage !== this.#diskSpaceUsage) {
        this.#diskSpaceUsage = usage;
        this.notify("disk_space_usage");
      }
    });
  }
}
