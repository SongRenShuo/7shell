//! Reading what the runtime printed into the shapes the interface draws.
//!
//! Four runtimes answer the same question in four dialects: Docker prints a pipe-separated line per
//! container, Podman and nerdctl print JSON, and WSLC prints a JSON array whose state and protocol
//! are numbers. The parsing here is deliberately forgiving in one direction only: a line that does
//! not parse is skipped and the rest of the answer is still used. A single malformed row must not
//! turn a list of forty containers into an error dialog.
//!
//! The other direction is bounded. A runtime will happily print tens of megabytes, and the answer
//! travels to the interface, so input, row count, and every list inside a detail are capped here.

use std::collections::{HashMap, HashSet};

use serde_json::{Map, Value};
use sevenshell_error::ShellError;
use sevenshell_types::{
    ComposeProject, ComposeServiceRow, ContainerDetail, ContainerDiskUsage, ContainerDiskUsageKind, ContainerEvent,
    ContainerImage, ContainerMount, ContainerPort, ContainerPruneReport, ContainerRegistrySettings, ContainerRuntime,
    ContainerRuntimeInfo, ContainerStateCount, ContainerStats, ContainerSummary, ImageLayer, NetworkAttachedContainer,
    NetworkDetail, NetworkSummary, VolumeSummary,
};

/// The largest answer that is still parsed. Beyond this the interface would be showing a table
/// nobody can read, and the tab is better off saying the output was too large.
const MAX_OUTPUT_BYTES: usize = 8 * 1024 * 1024;
/// A single JSON row longer than this is treated as a bad row rather than parsed.
const MAX_LINE_BYTES: usize = 1024 * 1024;
/// How many rows of any list are kept.
const MAX_ITEMS: usize = 10_000;
const MAX_ENV_ENTRIES: usize = 256;
const MAX_ENV_CHARS: usize = 4096;
const MAX_MOUNTS: usize = 256;
const MAX_PORTS: usize = 256;
const MAX_TEXT_CHARS: usize = 4096;
/// The inspection tab is a viewer, not an export.
const MAX_RAW_BYTES: usize = 512 * 1024;
const MAX_NAMESPACES: usize = 256;

/// What a runtime that never started anything prints for a time.
const ZERO_TIME: &str = "0001-01-01T00:00:00Z";

pub(crate) fn containers(runtime: ContainerRuntime, output: &str) -> Vec<ContainerSummary> {
    if runtime == ContainerRuntime::Docker {
        return docker_containers(output);
    }
    documents(output)
        .iter()
        .take(MAX_ITEMS)
        .map(container_summary)
        .collect()
}

fn docker_containers(output: &str) -> Vec<ContainerSummary> {
    let mut list = Vec::new();
    for line in capped(output).lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        // `splitn` rather than `split`: the last field is the health verdict, and a value
        // containing the separator would otherwise shift every field after it.
        let fields: Vec<&str> = line.splitn(8, '|').collect();
        if fields.len() != 8 {
            log::debug!("[container] skipped a malformed ps line: {line}");
            continue;
        }
        list.push(ContainerSummary {
            id: fields[0].trim().to_owned(),
            image: fields[1].trim().to_owned(),
            name: fields[2].trim().to_owned(),
            state: normalize_state(fields[3], fields[4]),
            status: fields[4].trim().to_owned(),
            ports: fields[5].trim().to_owned(),
            created_at: normalize_timestamp(fields[6]),
            // The verdict as the engine spells it; empty when there is no healthcheck. A verdict
            // the engine qualifies (`(health: starting)`) is reduced to the bare word the badge
            // names — the status column already carries the sentence.
            health: normalize_health(fields[7]),
        });
        if list.len() >= MAX_ITEMS {
            break;
        }
    }
    list
}

/// The health word a row badge names, or nothing when the engine said nothing.
///
/// Docker renders `.Health` bare for `ps`; some runtimes qualify it inside the status sentence.
/// Anything that is not one of the three words is left as it arrived: a verdict nobody named must
/// not be guessed at a translation.
fn normalize_health(field: &str) -> String {
    let field = field.trim();
    if matches!(field, "healthy" | "unhealthy" | "starting") {
        field.to_owned()
    } else {
        String::new()
    }
}

fn container_summary(map: &Map<String, Value>) -> ContainerSummary {
    let status = text(map, &["Status", "status"]);
    let mut ports = text(map, &["Ports", "ports"]);
    if ports.is_empty() {
        ports = port_list(map.get("Ports").or_else(|| map.get("ports")));
    }
    let name = list_text(map, &["Names", "names", "Name", "name"])
        .into_iter()
        .next()
        .unwrap_or_default();
    ContainerSummary {
        id: text(map, &["ID", "Id", "id", "ContainerID", "containerId"]),
        name,
        image: text(map, &["Image", "image"]),
        state: normalize_state(&text(map, &["State", "state"]), &status),
        status,
        ports,
        created_at: created_at(map),
        health: normalize_health(&text(map, &["Health", "health"])),
    }
}

/// One line of an `events` stream, as far as the interface follows it.
///
/// The three dialects that speak events name their fields differently: Docker puts the action in
/// `status` (older) or `Action` and the name inside `Actor.Attributes`; Podman puts `status` and a
/// top-level `name`. A line that does not parse — a trailing partial line from a closed channel,
/// a shape this build never met — is dropped rather than reported: an event the list cannot use
/// has no honest sentence to show.
pub(crate) fn container_event(line: &str) -> Option<ContainerEvent> {
    let line = line.trim();
    if line.is_empty() {
        return None;
    }
    let document: Value = serde_json::from_str(line).ok()?;
    let map = document.as_object()?;
    let actor = child(map, &["Actor"]);
    let attributes = actor.and_then(|actor| child(actor, &["Attributes"]));

    let mut id = text(map, &["id", "ID", "Id"]);
    seed(
        &mut id,
        actor.map_or_else(String::new, |actor| text(actor, &["ID", "id"])),
    );
    // An event with no id names nothing the list could follow; dropping it here is the same
    // decision the parser makes for a malformed row.
    if id.is_empty() {
        return None;
    }

    let mut name = text(map, &["name", "Name"]);
    seed(
        &mut name,
        attributes.map_or_else(String::new, |attrs| text(attrs, &["name", "Name"])),
    );

    Some(ContainerEvent {
        event_type: text(map, &["Type", "type"]),
        action: text(map, &["status", "Status", "Action", "action"]),
        id,
        name,
    })
}

/// Podman prints ports as objects and WSLC prints them with numeric protocols; both are folded
/// into the same `0.0.0.0:8080->80/tcp` sentence Docker prints.
fn port_list(value: Option<&Value>) -> String {
    match value {
        Some(Value::Array(entries)) => {
            let mut parts = Vec::new();
            for entry in entries {
                match entry {
                    Value::Object(port) => parts.push(format_port_object(port)),
                    Value::String(text) => parts.push(text.clone()),
                    _ => {}
                }
            }
            parts.retain(|part| !part.is_empty());
            parts.join(", ")
        }
        Some(Value::String(text)) => text.clone(),
        _ => String::new(),
    }
}

fn format_port_object(port: &Map<String, Value>) -> String {
    let container_port = text(port, &["container_port", "ContainerPort"]);
    if container_port.is_empty() {
        return String::new();
    }
    let protocol = match text(port, &["protocol", "Protocol"]).as_str() {
        // WSLC emits the IANA numbers rather than the names.
        "6" => "tcp".to_owned(),
        "17" => "udp".to_owned(),
        "" => "tcp".to_owned(),
        other => other.to_owned(),
    };
    let host_port = text(port, &["host_port", "HostPort"]);
    if host_port.is_empty() {
        return format!("{container_port}/{protocol}");
    }
    let host_ip = match text(port, &["host_ip", "HostIp", "BindingAddress"]) {
        ip if ip.is_empty() => "0.0.0.0".to_owned(),
        ip => ip,
    };
    format!("{host_ip}:{host_port}->{container_port}/{protocol}")
}

pub(crate) fn images(output: &str) -> Vec<ContainerImage> {
    documents(output)
        .iter()
        .take(MAX_ITEMS)
        .map(|map| {
            let mut repository = text(map, &["Repository", "repository"]);
            if repository.is_empty() {
                repository = list_text(map, &["Names", "names"])
                    .into_iter()
                    .next()
                    .unwrap_or_default();
            }
            let mut tag = text(map, &["Tag", "tag"]);
            if repository.is_empty() {
                repository = "<none>".to_owned();
            }
            if tag.is_empty() {
                tag = "<none>".to_owned();
            }
            ContainerImage {
                id: text(map, &["ID", "Id", "id"]),
                repository,
                tag,
                size: size(map),
                created_at: created_at(map),
            }
        })
        .collect()
}

pub(crate) fn image_history(output: &str) -> Vec<ImageLayer> {
    documents(output)
        .iter()
        .take(MAX_ITEMS)
        .map(|map| ImageLayer {
            id: text(map, &["ID", "Id", "id"]),
            created_by: bounded(&text(map, &["CreatedBy", "createdBy"]), MAX_TEXT_CHARS),
            size: size(map),
            // "3 weeks ago" is what a person wants beside a layer; the absolute time is the fallback.
            created_at: match text(map, &["CreatedSince", "createdSince"]) {
                since if !since.is_empty() => since,
                _ => created_at(map),
            },
        })
        .collect()
}

/// WSLC has no `history`; the layer digests are all its image inspect carries. They are listed
/// bottom-up there and top-down here, matching what `history` prints.
pub(crate) fn image_layers_from_inspect(output: &str) -> Result<Vec<ImageLayer>, ShellError> {
    let value: Value =
        serde_json::from_str(capped(output)).map_err(|error| malformed(&format!("image inspect: {error}")))?;
    let Value::Array(items) = value else {
        return Err(malformed("image inspect did not return an array"));
    };
    let Some(Value::Object(first)) = items.into_iter().next() else {
        return Err(malformed("image inspect returned nothing"));
    };
    let root = first
        .get("RootFS")
        .or_else(|| first.get("rootfs"))
        .and_then(Value::as_object);
    let layers = root
        .and_then(|root| root.get("Layers").or_else(|| root.get("layers")))
        .and_then(Value::as_array);
    let mut list = Vec::new();
    if let Some(layers) = layers {
        for layer in layers.iter().rev().take(MAX_ITEMS) {
            if let Some(id) = layer.as_str()
                && !id.is_empty()
            {
                list.push(ImageLayer {
                    id: id.to_owned(),
                    created_by: String::new(),
                    size: String::new(),
                    created_at: String::new(),
                });
            }
        }
    }
    Ok(list)
}

pub(crate) fn stats(output: &str) -> Vec<ContainerStats> {
    documents(output)
        .iter()
        .take(MAX_ITEMS)
        .map(|map| {
            let name = match text(map, &["Name", "name"]) {
                name if !name.is_empty() => name,
                _ => list_text(map, &["Names", "names"])
                    .into_iter()
                    .next()
                    .unwrap_or_default(),
            };
            let (memory_usage, memory_limit) = split_pair(&text(map, &["MemUsage", "mem_usage", "MemUsageBytes"]));
            let (network_input, network_output) = io_pair(
                map,
                &["NetIO", "net_io"],
                &["NetInput", "net_input"],
                &["NetOutput", "net_output"],
            );
            let (block_input, block_output) = io_pair(
                map,
                &["BlockIO", "block_io"],
                &["BlockInput", "block_input"],
                &["BlockOutput", "block_output"],
            );
            ContainerStats {
                id: text(map, &["ID", "Container", "ContainerID", "id"]),
                name,
                cpu_percent: percent(&text(map, &["CPUPerc", "CPUPercent", "cpu_percent", "cpu"])),
                memory_usage,
                memory_limit,
                memory_percent: percent(&text(map, &["MemPerc", "MemPercent", "mem_percent"])),
                network_input,
                network_output,
                block_input,
                block_output,
                pids: size_of(map, &["PIDs", "pids"]),
            }
        })
        .collect()
}

/// nerdctl prints a table; the first column is the name and the header is optional.
pub(crate) fn namespaces(output: &str) -> Vec<String> {
    let mut names = Vec::new();
    for line in capped(output).lines() {
        let Some(first) = line.split_whitespace().next() else {
            continue;
        };
        if first.eq_ignore_ascii_case("NAME") || first.eq_ignore_ascii_case("NAMESPACE") {
            continue;
        }
        if !names.iter().any(|existing: &String| existing == first) {
            names.push(first.to_owned());
        }
        if names.len() >= MAX_NAMESPACES {
            break;
        }
    }
    names
}

/// Where the engine pulls from: the mirrors its daemon was given and the proxy it was told to use.
///
/// Docker prints these at the top level of its `info` JSON — `RegistryConfig.Mirrors` for the
/// mirrors, `HttpProxy`/`HttpsProxy`/`NoProxy` for the proxy — with an unset proxy as an empty
/// string and no mirrors as an absent or empty list. Both absences are the honest empty answer
/// the interface draws its empty sentences from.
pub(crate) fn registry_settings(output: &str) -> ContainerRegistrySettings {
    let Some(document) = documents(output).into_iter().next() else {
        return ContainerRegistrySettings::default();
    };
    let mirrors = document
        .get("RegistryConfig")
        .or_else(|| document.get("registryConfig"))
        .and_then(Value::as_object)
        .and_then(|config| {
            config
                .get("Mirrors")
                .or_else(|| config.get("mirrors"))
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(Value::as_str)
                        .filter(|mirror| !mirror.is_empty())
                        .take(MAX_ITEMS)
                        .map(str::to_owned)
                        .collect::<Vec<String>>()
                })
        })
        .unwrap_or_default();
    ContainerRegistrySettings {
        mirrors,
        http_proxy: text(&document, &["HttpProxy", "httpProxy"]),
        https_proxy: text(&document, &["HttpsProxy", "httpsProxy"]),
        no_proxy: text(&document, &["NoProxy", "noProxy"]),
    }
}

/// The digests the local engine recorded for an image's pulls, as its `image inspect` answers them.
///
/// A pull through a transparent mirror records the digest under the repository it was asked for —
/// `busybox@sha256:…` — so these are compared by their digest part, not by the name in front of it.
pub(crate) fn repo_digests(output: &str) -> Vec<String> {
    let Ok(Value::Array(items)) = serde_json::from_str::<Value>(capped(output)) else {
        return Vec::new();
    };
    items
        .first()
        .and_then(Value::as_object)
        .and_then(|map| {
            map.get("RepoDigests")
                .or_else(|| map.get("repoDigests"))
                .and_then(Value::as_array)
        })
        .map(|digests| {
            digests
                .iter()
                .filter_map(Value::as_str)
                .filter(|digest| !digest.is_empty())
                .take(MAX_ITEMS)
                .map(str::to_owned)
                .collect::<Vec<String>>()
        })
        .unwrap_or_default()
}

/// The digest line `buildx imagetools inspect` prints — the one command line that states a tag's
/// pull digest outright.
pub(crate) fn imagetools_digest(output: &str) -> Option<String> {
    for line in capped(output).lines() {
        let line = line.trim();
        if let Some(digest) = line.strip_prefix("Digest:") {
            let digest = digest.trim();
            if !digest.is_empty() {
                return Some(digest.to_owned());
            }
        }
    }
    None
}

/// The digest a `manifest inspect --verbose` answer states, when it states one at all.
///
/// A registry that served a bare manifest prints one object whose `Descriptor.digest` is the pull
/// digest. A registry that served a list prints an array of per-platform manifests, and none of
/// their digests is the digest a pull records — so the honest answer here is nothing, not a
/// platform digest dressed up as the tag's.
pub(crate) fn manifest_inspect_digest(output: &str) -> Option<String> {
    let value: Value = serde_json::from_str(capped(output).trim()).ok()?;
    if let Value::Array(_) = value {
        return None;
    }
    let map = value.as_object()?;
    let digest = map
        .get("Descriptor")
        .or_else(|| map.get("descriptor"))
        .and_then(Value::as_object)
        .and_then(|descriptor| descriptor.get("digest").or_else(|| descriptor.get("Digest")))
        .and_then(Value::as_str)?;
    (!digest.is_empty()).then_some(digest.to_owned())
}

pub(crate) fn runtime_info(
    runtime: ContainerRuntime,
    info: Option<&str>,
    version: Option<&str>,
) -> ContainerRuntimeInfo {
    let mut result = ContainerRuntimeInfo {
        runtime: runtime.as_str().to_owned(),
        client_version: String::new(),
        client_component: String::new(),
        server_version: String::new(),
        server_component: String::new(),
        storage_driver: String::new(),
        cgroup_driver: String::new(),
        cgroup_version: String::new(),
        os: String::new(),
        arch: String::new(),
        kernel: String::new(),
        cpus: 0,
        memory: 0,
        containers_total: 0,
        containers_by_state: Vec::new(),
        images_total: 0,
        images_tagged: 0,
        images_dangling: 0,
        compose_available: false,
        network_available: false,
        manifest_inspect_available: false,
        // The events bit is decided by the probe at engine open, never parsed from `info`.
        events_available: false,
        // The volumes bit is the same kind of fact: probed once at open, never parsed from `info`.
        volume_available: false,
    };

    if let Some(document) = documents(info.unwrap_or_default()).into_iter().next() {
        apply_info(&document, &mut result);
    }
    if let Some(document) = documents(version.unwrap_or_default()).into_iter().next() {
        apply_version(&document, &mut result);
    }

    if result.client_version.is_empty() {
        result.client_version = result.server_version.clone();
    }
    if result.client_component.is_empty() {
        result.client_component = runtime.as_str().to_owned();
    }
    if result.server_component.is_empty() {
        result.server_component = default_server_component(runtime).to_owned();
    }
    result
}

fn default_server_component(runtime: ContainerRuntime) -> &'static str {
    match runtime {
        ContainerRuntime::Nerdctl => "containerd",
        other => other.as_str(),
    }
}

fn apply_info(map: &Map<String, Value>, result: &mut ContainerRuntimeInfo) {
    // Podman nests almost everything; Docker and nerdctl answer flat. Both are read in the same
    // pass, with the nested value winning where it exists.
    let host = child(map, &["host"]);
    let store = child(map, &["store"]);
    let version = child(map, &["version"]);

    if let Some(host) = host {
        result.os = match child(host, &["Distribution", "distribution"]) {
            Some(distribution) => {
                let name = text(distribution, &["Distribution", "distribution", "Name", "name"]);
                let version = text(distribution, &["Version", "version"]);
                format!("{name} {version}").trim().to_owned()
            }
            None => text(host, &["OS", "Os", "os"]),
        };
        result.arch = text(host, &["Arch", "arch", "Architecture", "architecture"]);
        result.kernel = text(host, &["Kernel", "kernel", "KernelVersion", "kernelVersion"]);
        result.cgroup_driver = text(
            host,
            &["CgroupsDriver", "cgroupsDriver", "CgroupDriver", "cgroupDriver"],
        );
        result.cgroup_version = text(host, &["CgroupsVersion", "cgroupsVersion", "CgroupVersion"]);
        result.cpus = count(host, &["CPUs", "cpus", "NCPU", "ncpu"]);
        result.memory = size_of(host, &["Memory", "memory"]);
    }
    if let Some(store) = store {
        result.storage_driver = text(store, &["GraphDriverName", "graphDriverName", "Driver", "driver"]);
        if let Some(containers) = child(store, &["containerStore", "ContainerStore"]) {
            result.containers_total = count(containers, &["number", "Number"]);
            push_state(result, "running", count(containers, &["running", "Running"]));
            push_state(result, "paused", count(containers, &["paused", "Paused"]));
            push_state(result, "stopped", count(containers, &["stopped", "Stopped"]));
        }
        if let Some(images) = child(store, &["imageStore", "ImageStore"]) {
            result.images_total = count(images, &["number", "Number"]);
        }
    }
    if let Some(version) = version {
        result.server_version = text(version, &["Version", "version"]);
    }

    seed(
        &mut result.server_version,
        text(map, &["ServerVersion", "serverVersion"]),
    );
    seed(&mut result.os, text(map, &["OperatingSystem", "operatingSystem"]));
    seed(&mut result.arch, text(map, &["Architecture", "architecture"]));
    seed(&mut result.kernel, text(map, &["KernelVersion", "kernelVersion"]));
    seed(&mut result.storage_driver, text(map, &["Driver", "driver"]));
    seed(&mut result.cgroup_driver, text(map, &["CgroupDriver", "cgroupDriver"]));
    seed(
        &mut result.cgroup_version,
        text(map, &["CgroupVersion", "cgroupVersion"]),
    );
    if result.cpus == 0 {
        result.cpus = count(map, &["NCPU", "ncpu"]);
    }
    if result.memory == 0 {
        result.memory = size_of(map, &["MemTotal", "memTotal"]);
    }

    if result.containers_total == 0 {
        result.containers_total = count(map, &["Containers", "containers"]);
    }
    if result.containers_by_state.is_empty() {
        push_state(
            result,
            "running",
            count(map, &["ContainersRunning", "containersRunning"]),
        );
        push_state(result, "paused", count(map, &["ContainersPaused", "containersPaused"]));
        push_state(
            result,
            "stopped",
            count(map, &["ContainersStopped", "containersStopped"]),
        );
        push_state(
            result,
            "created",
            count(map, &["ContainersCreated", "containersCreated"]),
        );
    }
    if result.images_total == 0 {
        result.images_total = count(map, &["Images", "images"]);
    }
    result.images_tagged = result.images_tagged.max(count(map, &["ImagesTagged", "imagesTagged"]));
    result.images_dangling = result
        .images_dangling
        .max(count(map, &["ImagesDangling", "imagesDangling"]));
}

fn push_state(result: &mut ContainerRuntimeInfo, state: &str, count: u32) {
    if count == 0 {
        return;
    }
    result.containers_by_state.push(ContainerStateCount {
        state: state.to_owned(),
        count,
    });
}

fn apply_version(map: &Map<String, Value>, result: &mut ContainerRuntimeInfo) {
    if let Some(client) = child(map, &["Client", "client"]) {
        result.client_version = text(client, &["Version", "version"]);
        result.client_component = component_name(client).unwrap_or_default();
    }
    if result.client_version.is_empty() {
        result.client_version = text(map, &["Version", "version"]);
    }

    // nerdctl reports one server object per backend, so `Server` is either an object or an array.
    match map.get("Server").or_else(|| map.get("server")) {
        Some(Value::Object(server)) => read_server(server, result),
        Some(Value::Array(servers)) => {
            for server in servers {
                if let Value::Object(server) = server {
                    read_server(server, result);
                }
            }
        }
        _ => {}
    }
}

fn read_server(server: &Map<String, Value>, result: &mut ContainerRuntimeInfo) {
    if result.server_version.is_empty() {
        result.server_version = text(server, &["Version", "version"]);
    }
    if result.server_component.is_empty()
        && let Some(name) = component_name(server)
    {
        result.server_component = name;
    }
    // The engine version is what a person means by "server version" for Docker; for nerdctl the
    // component list carries containerd instead.
    if let Some(components) = server.get("Components").or_else(|| server.get("components"))
        && let Some(list) = components.as_array()
    {
        let containerd = list
            .iter()
            .filter_map(Value::as_object)
            .find(|component| text(component, &["Name", "name"]) == "containerd");
        if let Some(containerd) = containerd
            && result.server_version.is_empty()
        {
            result.server_version = text(containerd, &["Version", "version"]);
        }
    }
}

fn component_name(map: &Map<String, Value>) -> Option<String> {
    let components = map.get("Components").or_else(|| map.get("components"))?.as_array()?;
    let first = components.first()?.as_object()?;
    let name = text(first, &["Name", "name"]);
    (!name.is_empty()).then_some(name)
}

pub(crate) fn detail(output: &str) -> Result<ContainerDetail, ShellError> {
    let value: Value = serde_json::from_str(capped(output)).map_err(|error| malformed(&format!("inspect: {error}")))?;
    let Value::Array(items) = value else {
        return Err(malformed("inspect did not return an array"));
    };
    let Some(Value::Object(map)) = items.into_iter().next() else {
        return Err(malformed("inspect returned nothing"));
    };

    let config = child(&map, &["Config", "config"]);
    let state = child(&map, &["State", "state"]);
    let host = child(&map, &["HostConfig", "hostConfig", "Hostconfig"]);
    let network = child(&map, &["NetworkSettings", "networkSettings"]);

    let section = |section: Option<&Map<String, Value>>, keys: &[&str]| {
        section.map(|section| text(section, keys)).unwrap_or_default()
    };

    let status = section(state, &["Status", "status"]);
    let (ip, gateway) = network_addresses(network, &map);

    let mut detail = ContainerDetail {
        id: text(&map, &["Id", "ID", "id"]),
        name: text(&map, &["Name", "name"]).trim_start_matches('/').to_owned(),
        image: section(config, &["Image", "image"]),
        state: status.clone(),
        status,
        started_at: normalize_timestamp(&section(state, &["StartedAt", "startedAt"])),
        finished_at: normalize_timestamp(&section(state, &["FinishedAt", "finishedAt"])),
        exit_code: state
            .and_then(|state| pick(state, &["ExitCode", "exitCode"]))
            .and_then(value_i64),
        oom_killed: state
            .and_then(|state| pick(state, &["OOMKilled", "oomKilled"]))
            .and_then(Value::as_bool)
            .unwrap_or(false),
        pid: state
            .and_then(|state| pick(state, &["Pid", "pid"]))
            .and_then(value_u64)
            .unwrap_or(0),
        restart_policy: restart_policy(host, &map),
        entrypoint: join_list(config.and_then(|config| pick(config, &["Entrypoint", "entrypoint"]))),
        command: join_list(config.and_then(|config| pick(config, &["Cmd", "cmd", "Command", "command"]))),
        work_dir: section(config, &["WorkingDir", "workingDir", "workDir"]),
        user: section(config, &["User", "user"]),
        network_mode: host
            .map(|host| text(host, &["NetworkMode", "networkMode"]))
            .unwrap_or_default(),
        ip,
        gateway,
        ports: collect_ports(network, &map),
        mounts: collect_mounts(&map),
        env: collect_env(config),
        raw: bounded(capped(output), MAX_RAW_BYTES),
    };
    detail.entrypoint = bounded(&detail.entrypoint, MAX_TEXT_CHARS);
    detail.command = bounded(&detail.command, MAX_TEXT_CHARS);
    Ok(detail)
}

fn restart_policy(host: Option<&Map<String, Value>>, map: &Map<String, Value>) -> String {
    if let Some(host) = host {
        match host.get("RestartPolicy").or_else(|| host.get("restartPolicy")) {
            Some(Value::Object(policy)) => return text(policy, &["Name", "name"]),
            Some(Value::String(policy)) => return policy.clone(),
            _ => {}
        }
        let named = text(host, &["RestartPolicyName", "restartPolicyName"]);
        if !named.is_empty() {
            return named;
        }
    }
    text(map, &["RestartPolicy", "restartPolicy", "restartPolicyName"])
}

fn network_addresses(network: Option<&Map<String, Value>>, map: &Map<String, Value>) -> (String, String) {
    let direct = |section: Option<&Map<String, Value>>| {
        section
            .map(|section| {
                let ip = text(section, &["IPAddress", "ipAddress", "ip"]);
                let gateway = text(section, &["Gateway", "gateway"]);
                (ip, gateway)
            })
            .unwrap_or_default()
    };
    let (mut ip, mut gateway) = direct(network);
    if !ip.is_empty() {
        return (ip, gateway);
    }
    // The OCI schema nests one settings object per network and has no top-level address.
    let networks = network
        .and_then(|network| network.get("networks").or_else(|| network.get("Networks")))
        .or_else(|| map.get("networks").or_else(|| map.get("Networks")))
        .and_then(Value::as_object);
    if let Some(networks) = networks {
        for settings in networks.values() {
            if let Some(settings) = settings.as_object() {
                if ip.is_empty() {
                    ip = text(settings, &["IPAddress", "ipAddress", "ip"]);
                }
                if gateway.is_empty() {
                    gateway = text(settings, &["Gateway", "gateway"]);
                }
            }
        }
    }
    (ip, gateway)
}

fn collect_ports(network: Option<&Map<String, Value>>, map: &Map<String, Value>) -> Vec<ContainerPort> {
    let mut ports = Vec::new();
    // Docker: a map of `80/tcp` to bindings; a null binding means exposed but not published.
    if let Some(bindings) = network
        .and_then(|network| network.get("Ports").or_else(|| network.get("ports")))
        .and_then(Value::as_object)
    {
        for (key, value) in bindings {
            let (container_port, protocol) = match key.split_once('/') {
                Some((port, protocol)) => (port.to_owned(), protocol.to_owned()),
                None => (key.clone(), "tcp".to_owned()),
            };
            let Some(entries) = value.as_array() else {
                continue;
            };
            for entry in entries {
                let Some(entry) = entry.as_object() else {
                    continue;
                };
                ports.push(ContainerPort {
                    host_ip: text(entry, &["HostIp", "hostIp", "HostIP", "host_ip"]),
                    host_port: text(entry, &["HostPort", "hostPort"]),
                    container_port: container_port.clone(),
                    protocol: protocol.clone(),
                });
            }
        }
    }
    // The OCI schema: a flat array at the top level.
    if ports.is_empty()
        && let Some(entries) = map.get("ports").or_else(|| map.get("Ports")).and_then(Value::as_array)
    {
        for entry in entries {
            let Some(entry) = entry.as_object() else {
                continue;
            };
            ports.push(ContainerPort {
                host_ip: text(entry, &["hostIP", "hostIp", "host_ip"]),
                host_port: text(entry, &["hostPort", "host_port"]),
                container_port: text(entry, &["containerPort", "container_port"]),
                protocol: match text(entry, &["protocol"]).as_str() {
                    "" => "tcp".to_owned(),
                    other => other.to_owned(),
                },
            });
        }
    }
    ports.sort_by(|left, right| {
        let left_port = left.container_port.parse::<u64>().unwrap_or(u64::MAX);
        let right_port = right.container_port.parse::<u64>().unwrap_or(u64::MAX);
        left_port
            .cmp(&right_port)
            .then_with(|| left.protocol.cmp(&right.protocol))
            .then_with(|| left.host_port.cmp(&right.host_port))
    });
    ports.truncate(MAX_PORTS);
    ports
}

fn collect_mounts(map: &Map<String, Value>) -> Vec<ContainerMount> {
    let mut mounts = Vec::new();
    let Some(entries) = map
        .get("Mounts")
        .or_else(|| map.get("mounts"))
        .and_then(Value::as_array)
    else {
        return mounts;
    };
    for entry in entries.iter().take(MAX_MOUNTS) {
        let Some(entry) = entry.as_object() else {
            continue;
        };
        let read_only = match entry.get("RW").or_else(|| entry.get("rw")).and_then(Value::as_bool) {
            Some(read_write) => !read_write,
            None => entry
                .get("ReadOnly")
                .or_else(|| entry.get("readOnly"))
                .and_then(Value::as_bool)
                .unwrap_or(false),
        };
        mounts.push(ContainerMount {
            source: text(entry, &["Source", "source"]),
            destination: text(entry, &["Destination", "destination"]),
            read_only,
        });
    }
    mounts
}

fn collect_env(config: Option<&Map<String, Value>>) -> Vec<String> {
    let Some(entries) = config
        .and_then(|config| config.get("Env").or_else(|| config.get("env")))
        .and_then(Value::as_array)
    else {
        return Vec::new();
    };
    entries
        .iter()
        .take(MAX_ENV_ENTRIES)
        .filter_map(Value::as_str)
        .map(|entry| bounded(entry, MAX_ENV_CHARS))
        .collect()
}

fn documents(output: &str) -> Vec<Map<String, Value>> {
    let output = capped(output).trim();
    if output.is_empty() {
        return Vec::new();
    }
    // WSLC prints one array; Podman prints one array; Docker and nerdctl print one object per
    // line. Podman's `info` is a single pretty-printed object, so a whole-document object is tried
    // before falling back to line-by-line. Trying the array first and then falling back covers
    // both without asking which runtime produced the text.
    if output.starts_with('[')
        && let Ok(Value::Array(items)) = serde_json::from_str::<Value>(output)
    {
        return items.into_iter().take(MAX_ITEMS).filter_map(object).collect();
    }
    if output.starts_with('{')
        && let Ok(Value::Object(map)) = serde_json::from_str::<Value>(output)
    {
        return vec![map];
    }
    let mut list = Vec::new();
    for line in output.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        if line.len() > MAX_LINE_BYTES {
            log::debug!("[container] skipped an oversized output line");
            continue;
        }
        match serde_json::from_str::<Value>(line) {
            Ok(value) => match object(value) {
                Some(map) => list.push(map),
                None => log::debug!("[container] skipped a JSON line that is not an object"),
            },
            Err(error) => log::debug!("[container] skipped a bad JSON line: {error}"),
        }
        if list.len() >= MAX_ITEMS {
            break;
        }
    }
    list
}

fn object(value: Value) -> Option<Map<String, Value>> {
    match value {
        Value::Object(map) => Some(map),
        _ => None,
    }
}

fn capped(output: &str) -> &str {
    if output.len() <= MAX_OUTPUT_BYTES {
        return output;
    }
    let mut end = MAX_OUTPUT_BYTES;
    while end > 0 && !output.is_char_boundary(end) {
        end -= 1;
    }
    // Cutting at the last whole line keeps a half-written row out of the parser.
    match output[..end].rfind('\n') {
        Some(index) => &output[..index],
        None => &output[..end],
    }
}

fn bounded(text: &str, limit: usize) -> String {
    if text.chars().count() <= limit {
        return text.to_owned();
    }
    let mut bounded: String = text.chars().take(limit).collect();
    bounded.push_str("...");
    bounded
}

fn child<'a>(map: &'a Map<String, Value>, keys: &[&str]) -> Option<&'a Map<String, Value>> {
    keys.iter().find_map(|key| map.get(*key).and_then(Value::as_object))
}

/// Fills a field only when the nested shape did not already answer it.
fn seed(field: &mut String, value: String) {
    if field.is_empty() {
        *field = value;
    }
}

fn pick<'a>(map: &'a Map<String, Value>, keys: &[&str]) -> Option<&'a Value> {
    keys.iter()
        .find_map(|key| map.get(*key))
        .filter(|value| !value.is_null())
}

fn text(map: &Map<String, Value>, keys: &[&str]) -> String {
    match pick(map, keys) {
        Some(Value::String(value)) => value.clone(),
        Some(Value::Number(value)) => value.to_string(),
        Some(Value::Bool(value)) => value.to_string(),
        _ => String::new(),
    }
}

fn list_text(map: &Map<String, Value>, keys: &[&str]) -> Vec<String> {
    match pick(map, keys) {
        Some(Value::String(value)) if !value.is_empty() => vec![value.clone()],
        Some(Value::Array(items)) => items.iter().filter_map(Value::as_str).map(str::to_owned).collect(),
        _ => Vec::new(),
    }
}

fn join_list(value: Option<&Value>) -> String {
    match value {
        Some(Value::Array(items)) => items.iter().filter_map(Value::as_str).collect::<Vec<&str>>().join(" "),
        Some(Value::String(value)) => value.clone(),
        _ => String::new(),
    }
}

fn value_i64(value: &Value) -> Option<i64> {
    match value {
        Value::Number(number) => number.as_i64(),
        Value::String(text) => text.parse().ok(),
        _ => None,
    }
}

fn value_u64(value: &Value) -> Option<u64> {
    value_i64(value).and_then(|value| u64::try_from(value).ok())
}

fn count(map: &Map<String, Value>, keys: &[&str]) -> u32 {
    pick(map, keys)
        .and_then(value_i64)
        .and_then(|value| u32::try_from(value).ok())
        .unwrap_or(0)
}

fn size_of(map: &Map<String, Value>, keys: &[&str]) -> u64 {
    match pick(map, keys) {
        Some(Value::Number(number)) => number.as_u64().unwrap_or_else(|| number.as_f64().unwrap_or(0.0) as u64),
        Some(Value::String(value)) => parse_size(value),
        _ => 0,
    }
}

fn size(map: &Map<String, Value>) -> String {
    match pick(map, &["Size", "size"]) {
        Some(Value::String(value)) => value.clone(),
        Some(Value::Number(number)) => human_size(number.as_i64().unwrap_or(0)),
        _ => String::new(),
    }
}

fn human_size(bytes: i64) -> String {
    const UNITS: [char; 6] = ['K', 'M', 'G', 'T', 'P', 'E'];
    if bytes < 1024 {
        return format!("{}B", bytes.max(0));
    }
    let mut divisor = 1024_i64;
    let mut exponent = 0_usize;
    while exponent + 1 < UNITS.len() && bytes / divisor >= 1024 {
        divisor *= 1024;
        exponent += 1;
    }
    format!("{:.1}{}B", bytes as f64 / divisor as f64, UNITS[exponent])
}

/// Reads "1.395MiB / 15.04GiB" — the shape Docker and Podman print for memory.
fn split_pair(text: &str) -> (u64, u64) {
    let mut parts = text.split('/');
    let first = parse_size(parts.next().unwrap_or_default());
    let second = parts.next().map(parse_size).unwrap_or(0);
    (first, second)
}

fn io_pair(map: &Map<String, Value>, combined: &[&str], input: &[&str], output: &[&str]) -> (u64, u64) {
    let combined = text(map, combined);
    if !combined.trim().is_empty() {
        return split_pair(&combined);
    }
    (size_of(map, input), size_of(map, output))
}

/// Accepts the human strings the CLIs print and bare byte counts (WSLC prints numbers).
fn parse_size(text: &str) -> u64 {
    let text = text.trim();
    if text.is_empty() || text == "-" || text.eq_ignore_ascii_case("n/a") {
        return 0;
    }
    let number: String = text
        .chars()
        .take_while(|character| character.is_ascii_digit() || *character == '.')
        .collect();
    let unit: String = text[number.len()..].trim().to_ascii_lowercase();
    let Ok(value) = number.parse::<f64>() else {
        return 0;
    };
    let multiplier = match unit.as_str() {
        "" | "b" => 1.0,
        "k" | "kb" => 1_000.0,
        "kib" => 1024.0,
        "m" | "mb" => 1_000_000.0,
        "mib" => 1024.0 * 1024.0,
        "g" | "gb" => 1_000_000_000.0,
        "gib" => 1024.0 * 1024.0 * 1024.0,
        "t" | "tb" => 1_000_000_000_000.0,
        "tib" => 1024.0 * 1024.0 * 1024.0 * 1024.0,
        "p" | "pb" => 1_000_000_000_000_000.0,
        "pib" => 1024.0 * 1024.0 * 1024.0 * 1024.0 * 1024.0,
        _ => return 0,
    };
    (value * multiplier) as u64
}

fn percent(text: &str) -> f64 {
    text.trim().trim_end_matches('%').parse::<f64>().unwrap_or(0.0)
}

fn created_at(map: &Map<String, Value>) -> String {
    match pick(
        map,
        &[
            "CreatedAt",
            "Created",
            "CreatedSince",
            "created",
            "createdAt",
            "createdSince",
        ],
    ) {
        Some(Value::String(value)) if !value.trim().is_empty() => normalize_timestamp(value),
        Some(Value::Number(number)) => {
            let seconds = number.as_i64().unwrap_or(0);
            unix_timestamp(seconds)
        }
        _ => String::new(),
    }
}

/// Turns the three shapes the runtimes print into one `YYYY-MM-DD HH:MM:SS`.
///
/// Docker prints `2026-08-24 09:15:00 +0800 CST`, nerdctl prints RFC 3339, and Podman and WSLC
/// print a Unix timestamp. Only the wall clock is kept: converting an offset needs a time zone
/// database this crate does not carry, and the runtime already printed the time in the zone it
/// considered local.
fn normalize_timestamp(raw: &str) -> String {
    let raw = raw.trim();
    if raw.is_empty() || raw == ZERO_TIME {
        return String::new();
    }
    let bytes = raw.as_bytes();
    if bytes.len() >= 19
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && (bytes[10] == b'T' || bytes[10] == b' ')
        && bytes[11..19].iter().enumerate().all(|(index, byte)| {
            if index == 2 || index == 5 {
                *byte == b':'
            } else {
                byte.is_ascii_digit()
            }
        })
    {
        return format!("{} {}", &raw[..10], &raw[11..19]);
    }
    raw.to_owned()
}

fn unix_timestamp(seconds: i64) -> String {
    let days = seconds.div_euclid(86_400);
    let remainder = seconds.rem_euclid(86_400);
    let (year, month, day) = civil_date(days);
    format!(
        "{year:04}-{month:02}-{day:02} {:02}:{:02}:{:02}",
        remainder / 3_600,
        (remainder % 3_600) / 60,
        remainder % 60
    )
}

/// Days since the Unix epoch to a calendar date, by the algorithm the `chrono` crate documents
/// (Howard Hinnant's `civil_from_days`). A dependency for one conversion is not worth it.
fn civil_date(days: i64) -> (i64, u32, u32) {
    let shifted = days + 719_468;
    let era = if shifted >= 0 { shifted } else { shifted - 146_096 } / 146_097;
    let day_of_era = shifted - era * 146_097;
    let year_of_era = (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let year = year_of_era + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_index = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_index + 2) / 5 + 1;
    let month = if month_index < 10 {
        month_index + 3
    } else {
        month_index - 9
    };
    (year + i64::from(month <= 2), month as u32, day as u32)
}

/// Folds the four vocabularies into the words the interface switches on.
fn normalize_state(state: &str, status: &str) -> String {
    let state = state.trim();
    match state {
        // WSLC prints the OCI status as a number and has no human sentence beside it.
        "0" | "1" => return "created".to_owned(),
        "2" => return "running".to_owned(),
        "3" | "5" => return "exited".to_owned(),
        "4" => return "paused".to_owned(),
        _ => {}
    }
    let lower = state.to_ascii_lowercase();
    match lower.as_str() {
        "running" => return "running".to_owned(),
        "stopped" | "terminated" | "exited" => return "exited".to_owned(),
        "paused" => return "paused".to_owned(),
        "created" | "restarting" => return state.to_owned(),
        _ => {}
    }
    if lower.starts_with("exited") {
        return "exited".to_owned();
    }
    if lower.starts_with("paused") {
        return "paused".to_owned();
    }
    let status = status.trim();
    if status.starts_with("Up") || status.eq_ignore_ascii_case("running") {
        return "running".to_owned();
    }
    if status.starts_with("Exited")
        || status.eq_ignore_ascii_case("exited")
        || status.eq_ignore_ascii_case("stopped")
        || status.eq_ignore_ascii_case("terminated")
    {
        return "exited".to_owned();
    }
    if status.starts_with("Paused") || status.eq_ignore_ascii_case("paused") {
        return "paused".to_owned();
    }
    if !status.is_empty() {
        return "unknown".to_owned();
    }
    state.to_owned()
}

fn malformed(detail: &str) -> ShellError {
    ShellError::container_command_failed("the inspect request", detail)
}

// -- Networks ----------------------------------------------------------------

/// The network names a `network ls` answer carries, for the one inspect call that follows.
pub(crate) fn network_names(ls: &str) -> Vec<String> {
    documents(ls)
        .into_iter()
        .take(MAX_ITEMS)
        .filter_map(|row| {
            let name = text(&row, &["Name", "name"]);
            if name.is_empty() { None } else { Some(name) }
        })
        .collect()
}

/// Folds a `network ls` answer and one inspect answer into the list rows the interface draws.
///
/// The ls carries what every network has (name, driver, scope); the inspect carries what only the
/// inspect has (the IPAM addresses and the attached containers). A network whose inspect row is
/// missing still shows — with empty addresses — rather than taking the whole list down with it.
pub(crate) fn networks(ls: &str, inspect: &str) -> Vec<NetworkSummary> {
    let inspected: Vec<Map<String, Value>> = documents(inspect);
    documents(ls)
        .into_iter()
        .take(MAX_ITEMS)
        .map(|row| {
            let name = text(&row, &["Name", "name"]);
            let detail = inspected
                .iter()
                .find(|map| text(map, &["Name", "name"]) == name && !name.is_empty());
            network_summary(&row, detail, &name)
        })
        .collect()
}

fn network_summary(row: &Map<String, Value>, detail: Option<&Map<String, Value>>, name: &str) -> NetworkSummary {
    let mut subnet = String::new();
    let mut gateway = String::new();
    let mut ip_range = String::new();
    let mut containers = 0u32;
    if let Some(detail) = detail {
        if let Some(config) = pick(detail, &["IPAM", "ipam"])
            .and_then(Value::as_object)
            .and_then(|ipam| pick(ipam, &["Config", "config"]))
            .and_then(Value::as_array)
            .and_then(|items| items.first())
            .and_then(Value::as_object)
        {
            subnet = text(config, &["Subnet", "subnet"]);
            gateway = text(config, &["Gateway", "gateway"]);
            ip_range = text(config, &["IPRange", "ipRange"]);
        }
        containers = pick(detail, &["Containers", "containers"])
            .and_then(Value::as_object)
            .map(|map| map.len() as u32)
            .unwrap_or(0);
    }
    NetworkSummary {
        name: name.to_owned(),
        driver: text(row, &["Driver", "driver"]),
        scope: text(row, &["Scope", "scope"]),
        subnet,
        gateway,
        ip_range,
        ipv6: boolean(
            detail.and_then(|d| pick(d, &["EnableIPv6", "enableIPv6"])),
            pick(row, &["IPv6", "ipv6"]),
        ),
        internal: boolean(
            detail.and_then(|d| pick(d, &["Internal", "internal"])),
            pick(row, &["Internal", "internal"]),
        ),
        containers,
    }
}

/// One boolean from two answers that may each carry it, in either spelling the CLIs print.
///
/// The first answer that speaks wins: the inspect's typed `EnableIPv6` outranks the string the
/// `ls` printed, wherever the engine prints them differently.
fn boolean(primary: Option<&Value>, secondary: Option<&Value>) -> bool {
    for candidate in [primary, secondary].into_iter().flatten() {
        match candidate {
            Value::Bool(value) => return *value,
            Value::String(text) => return text.eq_ignore_ascii_case("true"),
            _ => {}
        }
    }
    false
}

/// How many containers the engine says are attached to one network, read out of its inspect.
///
/// A network that does not answer its own inspect is a refusal the caller sees, not an empty
/// count: an empty count would let the removal through.
pub(crate) fn network_container_count(inspect: &str, name: &str) -> Result<u32, ShellError> {
    for row in documents(inspect) {
        if text(&row, &["Name", "name"]) == name.trim() {
            return Ok(pick(&row, &["Containers", "containers"])
                .and_then(Value::as_object)
                .map(|map| map.len() as u32)
                .unwrap_or(0));
        }
    }
    Err(malformed(&format!("the network {name} was not in the inspect answer")))
}

/// One network's inspect, read in full for the detail drawer.
///
/// The address half is the same fold the list row uses — one reader for one answer, so the drawer
/// and the row can never disagree about a subnet. What the drawer adds is the id and the attached
/// containers, which the row only counts: a container's name comes from its own entry, and its
/// address from an entry that may not carry one (a container attached without an address of its own
/// is listed with an empty one rather than left out).
///
/// A name the inspect did not answer is a refusal, the way the guardrail's read is: the drawer was
/// opened for one network, and showing an empty drawer instead would look like a network with
/// nothing on it.
pub(crate) fn network_detail(inspect: &str, name: &str) -> Result<NetworkDetail, ShellError> {
    let documents = documents(inspect);
    let Some(row) = documents.iter().find(|map| text(map, &["Name", "name"]) == name.trim()) else {
        return Err(malformed(&format!("the network {name} was not in the inspect answer")));
    };
    let mut detail = NetworkDetail {
        name: name.trim().to_owned(),
        id: text(row, &["Id", "ID", "id"]),
        driver: text(row, &["Driver", "driver"]),
        scope: text(row, &["Scope", "scope"]),
        ipv6: boolean(pick(row, &["EnableIPv6", "enableIPv6"]), None),
        internal: boolean(pick(row, &["Internal", "internal"]), None),
        ..NetworkDetail::default()
    };
    if let Some(config) = pick(row, &["IPAM", "ipam"])
        .and_then(Value::as_object)
        .and_then(|ipam| pick(ipam, &["Config", "config"]))
        .and_then(Value::as_array)
        .and_then(|items| items.first())
        .and_then(Value::as_object)
    {
        detail.subnet = text(config, &["Subnet", "subnet"]);
        detail.gateway = text(config, &["Gateway", "gateway"]);
        detail.ip_range = text(config, &["IPRange", "ipRange"]);
    }
    if let Some(attached) = pick(row, &["Containers", "containers"]).and_then(Value::as_object) {
        detail.attached = attached
            .iter()
            .take(MAX_ITEMS)
            .map(|(id, entry)| {
                let entry = entry.as_object();
                NetworkAttachedContainer {
                    id: bounded(id, MAX_TEXT_CHARS),
                    name: entry.map(|entry| text(entry, &["Name", "name"])).unwrap_or_default(),
                    ipv4_address: entry
                        .map(|entry| without_prefix_length(&text(entry, &["IPv4Address", "ipv4Address"])))
                        .unwrap_or_default(),
                }
            })
            .collect();
    }
    Ok(detail)
}

/// An address with its prefix length taken off (`172.17.0.2/16` → `172.17.0.2`).
///
/// Only the length goes: an address that carries none is handed back as printed, and an IPv6 one
/// keeps its colons — a naive split on the last `:` would eat the address instead of the prefix.
fn without_prefix_length(address: &str) -> String {
    match address.rsplit_once('/') {
        Some((address, length)) if !length.is_empty() && length.chars().all(|c| c.is_ascii_digit()) => {
            address.to_owned()
        }
        _ => address.to_owned(),
    }
}

// -- Disk usage, volumes, prune reports ----------------------------------------

/// The engine's own `system df` answer, one row per kind of disk object it counts.
///
/// A type word this build does not name — a plugin's own section — is dropped rather than guessed
/// at: the cleanup page draws four rows, and a fifth row nobody asked for would be a guess about
/// what the engine meant.
pub(crate) fn disk_usage(output: &str) -> Vec<ContainerDiskUsage> {
    documents(output)
        .into_iter()
        .take(MAX_ITEMS)
        .filter_map(|row| {
            let kind = match text(&row, &["Type", "type"]).as_str() {
                "Images" => ContainerDiskUsageKind::Images,
                "Containers" => ContainerDiskUsageKind::Containers,
                "Local Volumes" => ContainerDiskUsageKind::Volumes,
                "Build Cache" => ContainerDiskUsageKind::BuildCache,
                _ => return None,
            };
            Some(ContainerDiskUsage {
                kind,
                count: count(&row, &["Count", "count"]),
                size: df_size(&row, &["Size", "size"]),
                reclaimable: df_size(&row, &["Reclaimable", "reclaimable"]),
            })
        })
        .collect()
}

/// The human size one `system df` field carries. The table form hangs a share on the reclaimable
/// number (`1.2GB (74%)`); the JSON form does not, but a reader that takes the parenthesis off
/// costs nothing and keeps both dialects alive.
fn df_size(map: &Map<String, Value>, keys: &[&str]) -> u64 {
    let raw = text(map, keys);
    let raw = match raw.find(" (") {
        Some(index) => &raw[..index],
        None => raw.as_str(),
    };
    parse_size(raw)
}

/// The volumes a `volume ls` answer carries, in the order the engine gave them, with the
/// containers that mount them folded in from the `ps` mount table beside it.
///
/// The listing of an older daemon names no sizes and no creation dates; the row is still shown —
/// a volume the engine cannot size is a volume the engine holds — and the empty reading draws a
/// dash rather than a zero, which would read as "nothing stored". The reference list is the one
/// field the listing never carries, which is why it arrives as a second answer.
pub(crate) fn volumes(output: &str, mounts: &str) -> Vec<VolumeSummary> {
    let references = volume_references(mounts);
    documents(output)
        .into_iter()
        .take(MAX_ITEMS)
        .filter_map(|row| {
            let name = text(&row, &["Name", "name"]);
            if name.is_empty() {
                return None;
            }
            let containers = references.get(&name).cloned().unwrap_or_default();
            Some(VolumeSummary {
                name,
                driver: text(&row, &["Driver", "driver"]),
                mountpoint: text(&row, &["Mountpoint", "mountpoint"]),
                size: text(&row, &["Size", "size"]),
                created_at: text(&row, &["CreatedAt", "createdAt"]),
                containers,
            })
        })
        .collect()
}

/// Which containers mount which named volumes, read from the `ps` mount table.
///
/// The engine prints `.Mounts` as one comma-separated list per container, each entry
/// `volume:/path` for a named volume or a bare path for a bind. Only the named form names a volume
/// this page draws; a bind is a host directory and belongs to no volume row. The same volume
/// mounted twice by one container is one reference, because the question the page asks is "how many
/// containers", not "how many mounts".
fn volume_references(mounts: &str) -> HashMap<String, Vec<String>> {
    let mut references: HashMap<String, Vec<String>> = HashMap::new();
    for line in capped(mounts).lines().take(MAX_ITEMS) {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        // `splitn` rather than `split`: a mount entry may contain the separator in a path, and the
        // id is the only field on the left.
        let (id, list) = match line.split_once('|') {
            Some((id, list)) => (id.trim(), list),
            None => continue,
        };
        if id.is_empty() {
            continue;
        }
        for entry in list.split(',').take(MAX_MOUNTS) {
            let entry = entry.trim();
            let Some((source, _)) = entry.split_once(':') else {
                // A bind mount prints a bare path — a host directory, not a volume row.
                continue;
            };
            let source = source.trim();
            // A Windows path (`C:\data:/in/container`) would read as the volume "C": the engine
            // prints it that way, and the volume list never carries a one-letter name.
            if source.is_empty() || source.len() < 2 {
                continue;
            }
            let named = references.entry(source.to_owned()).or_default();
            if !named.iter().any(|existing| existing == id) {
                named.push(id.to_owned());
            }
        }
    }
    references
}

/// Reads a `prune -f` answer: the objects the engine said it deleted, and the bytes it said it
/// gave back.
///
/// The three prunes this build runs print the same shape — a `Deleted …:` heading, one object per
/// line, a blank line, and a closing `Total reclaimed space:` sentence — so one reader serves all.
/// Lines the engine printed that name no object are prose and are left out; the report is a list
/// of what went, not a transcript.
pub(crate) fn prune_report(output: &str) -> ContainerPruneReport {
    let mut deleted: Vec<String> = Vec::new();
    let mut reclaimed = 0u64;
    let mut in_deleted = false;
    for line in capped(output).lines() {
        let line = line.trim();
        if let Some(size) = line.strip_prefix("Total reclaimed space:") {
            reclaimed = parse_size(size);
            in_deleted = false;
            continue;
        }
        if line.starts_with("Deleted") && line.ends_with(':') {
            in_deleted = true;
            continue;
        }
        if line.is_empty() {
            in_deleted = false;
            continue;
        }
        if in_deleted {
            let entry = line
                .strip_prefix("deleted: ")
                .or_else(|| line.strip_prefix("untagged: "))
                .unwrap_or(line)
                .trim();
            if !entry.is_empty() && deleted.len() < MAX_ITEMS {
                deleted.push(entry.to_owned());
            }
        }
    }
    ContainerPruneReport { reclaimed, deleted }
}

// -- Compose -----------------------------------------------------------------

/// Folds a `compose ls` answer and the labelled `ps` answer into the project rows.
///
/// The ls names the projects and where their files live; the labelled ps carries every container
/// with a project label, from which the service and container counts are folded — one call for
/// the whole list, not one per project.
pub(crate) fn compose_projects(ls: &str, labelled_ps: &str) -> Vec<ComposeProject> {
    let mut services: HashMap<String, HashSet<String>> = HashMap::new();
    let mut containers: HashMap<String, u32> = HashMap::new();
    for row in documents(labelled_ps) {
        // Two shapes for the same field: newer CLIs print the labels as an object, the Compose
        // plugin's `ps` prints them as the comma-joined `key=value` sentence it shows humans.
        // Either shape carries the two labels the project list folds.
        let (project, service) = match pick(&row, &["Labels", "labels"]) {
            Some(Value::Object(labels)) => (label_text(labels, PROJECT_LABEL), label_text(labels, SERVICE_LABEL)),
            Some(Value::String(joined)) => string_labels(joined),
            _ => (String::new(), String::new()),
        };
        if project.is_empty() {
            continue;
        }
        *containers.entry(project.clone()).or_insert(0) += 1;
        if !service.is_empty() {
            services.entry(project).or_default().insert(service);
        }
    }
    documents(ls)
        .into_iter()
        .take(MAX_ITEMS)
        .map(|row| {
            let name = text(&row, &["Name", "name"]);
            ComposeProject {
                services: services.get(&name).map(|set| set.len() as u32).unwrap_or(0),
                containers: containers.get(&name).copied().unwrap_or(0),
                name,
                status: text(&row, &["Status", "status"]),
                config_files: text(&row, &["ConfigFiles", "configFiles"]),
            }
        })
        .filter(|row| !row.name.is_empty())
        .collect()
}

/// The two labels the project list folds out of every Compose container.
const PROJECT_LABEL: &str = "com.docker.compose.project";
const SERVICE_LABEL: &str = "com.docker.compose.service";

fn label_text(labels: &Map<String, Value>, key: &str) -> String {
    match labels.get(key) {
        Some(Value::String(value)) => value.clone(),
        _ => String::new(),
    }
}

/// Reads the comma-joined `key=value` sentence. Label values may carry commas, so the two
/// Compose labels are cut by key rather than trusted to position: each segment is a pair whose
/// key ends at its first `=`, and only an exact match is taken.
fn string_labels(joined: &str) -> (String, String) {
    let mut project = String::new();
    let mut service = String::new();
    for pair in joined.split(',') {
        let Some((key, value)) = pair.split_once('=') else {
            continue;
        };
        match key.trim() {
            PROJECT_LABEL if project.is_empty() => project = value.trim().to_owned(),
            SERVICE_LABEL if service.is_empty() => service = value.trim().to_owned(),
            _ => {}
        }
    }
    (project, service)
}

/// Reads a `compose ps` answer into the service rows of one project.
pub(crate) fn compose_services(ps: &str) -> Vec<ComposeServiceRow> {
    documents(ps)
        .into_iter()
        .take(MAX_ITEMS)
        .map(|row| ComposeServiceRow {
            id: text(&row, &["ID", "Id", "id"]),
            name: text(&row, &["Name", "name"]),
            service: text(&row, &["Service", "service"]),
            state: text(&row, &["State", "state"]),
            health: text(&row, &["Health", "health"]),
            status: text(&row, &["Status", "status"]),
        })
        .filter(|row| !row.name.is_empty() || !row.service.is_empty())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const DOCKER_PS: &str = include_str!("../testdata/docker_ps.txt");
    const PODMAN_PS: &str = include_str!("../testdata/podman_ps.json");
    const NERDCTL_PS: &str = include_str!("../testdata/nerdctl_ps.jsonl");
    const WSLC_PS: &str = include_str!("../testdata/wslc_ps.json");
    const DOCKER_IMAGES: &str = include_str!("../testdata/docker_images.jsonl");
    const PODMAN_IMAGES: &str = include_str!("../testdata/podman_images.json");
    const WSLC_IMAGES: &str = include_str!("../testdata/wslc_images.json");
    const DOCKER_STATS: &str = include_str!("../testdata/docker_stats.jsonl");
    const PODMAN_STATS: &str = include_str!("../testdata/podman_stats.json");
    const DOCKER_INSPECT: &str = include_str!("../testdata/docker_inspect.json");
    const DOCKER_SYSTEM_DF: &str = include_str!("../testdata/docker_system_df.jsonl");
    const DOCKER_VOLUMES: &str = include_str!("../testdata/docker_volumes.jsonl");
    const WSLC_INSPECT: &str = include_str!("../testdata/wslc_inspect.json");
    const DOCKER_HISTORY: &str = include_str!("../testdata/docker_history.jsonl");
    const WSLC_IMAGE_INSPECT: &str = include_str!("../testdata/wslc_image_inspect.json");
    const NERDCTL_NAMESPACES: &str = include_str!("../testdata/nerdctl_namespaces.txt");
    const DOCKER_INFO: &str = include_str!("../testdata/docker_info.json");
    const DOCKER_VERSION: &str = include_str!("../testdata/docker_version.json");
    const PODMAN_INFO: &str = include_str!("../testdata/podman_info.json");
    const PODMAN_VERSION: &str = include_str!("../testdata/podman_version.json");
    const NERDCTL_VERSION: &str = include_str!("../testdata/nerdctl_version.json");

    #[test]
    fn docker_ps_lines_become_rows_and_a_bad_line_is_skipped() {
        let rows = containers(ContainerRuntime::Docker, DOCKER_PS);
        assert_eq!(rows.len(), 3, "a malformed line should be skipped, not fatal: {rows:?}");
        assert_eq!(rows[0].id, "7c1a2b3c4d5e");
        assert_eq!(rows[0].name, "web");
        assert_eq!(rows[0].image, "nginx:1.27");
        assert_eq!(rows[0].state, "running");
        assert_eq!(rows[0].ports, "0.0.0.0:8080->80/tcp");
        assert_eq!(rows[0].created_at, "2026-08-24 09:15:00");
        assert_eq!(rows[1].state, "exited");
    }

    #[test]
    fn the_health_verdict_travels_with_the_row_and_no_healthcheck_is_no_verdict() {
        let rows = containers(ContainerRuntime::Docker, DOCKER_PS);
        assert_eq!(rows[0].health, "healthy", "the engine's own word, as printed");
        assert_eq!(rows[1].health, "", "a container without a healthcheck draws no badge");
        assert_eq!(rows[2].health, "starting");

        // A word the engine qualifies inside the status sentence is still reduced to the bare
        // word, and a word nobody named is left blank rather than guessed at.
        let line = "abc123|nginx:1.27|web|running|Up 1 minute (health: starting)||2026-08-24 09:15:00 +0800 CST|(health: starting)";
        let rows = containers(ContainerRuntime::Docker, line);
        assert_eq!(rows[0].health, "");
    }

    /// The pipe output a current engine prints for the same template, taken from the server whose
    /// `ps` JSON carries a health field (a v29 CLI): rows in every state, verdicts healthy,
    /// unhealthy, starting and absent, and ports in both the IPv4 and the bare-exposure shape.
    const DOCKER_PS_HEALTH_STATUS: &str = include_str!("../testdata/docker_ps_health_status.txt");

    #[test]
    fn the_server_shape_ps_including_the_health_column_parses_whole() {
        let rows = containers(ContainerRuntime::Docker, DOCKER_PS_HEALTH_STATUS);
        assert_eq!(rows.len(), 8, "every row the engine printed is a row drawn: {rows:?}");

        assert_eq!(rows[0].name, "web-gateway");
        assert_eq!(rows[0].health, "healthy");
        assert_eq!(rows[0].status, "Up 3 hours (healthy)");
        assert_eq!(rows[0].ports, "0.0.0.0:8080->80/tcp, [::]:8080->80/tcp");
        assert_eq!(rows[0].created_at, "2026-11-21 08:15:04");

        assert_eq!(
            rows[1].health, "unhealthy",
            "the verdict travels as the engine spells it"
        );
        assert_eq!(rows[2].health, "starting", "a starting healthcheck is its own verdict");
        assert_eq!(rows[3].health, "", "no healthcheck is no badge, not a guessed word");
        assert_eq!(rows[3].ports, "", "an empty column between separators stays empty");
        assert_eq!(rows[4].state, "paused");
        assert_eq!(rows[5].state, "exited");
        assert_eq!(rows[5].health, "");
        assert_eq!(rows[6].state, "created");
        assert_eq!(rows[7].state, "restarting");
        assert_eq!(rows[7].status, "Restarting (1) 5 seconds ago");
    }

    #[test]
    fn podman_ps_object_ports_and_names_are_flattened() {
        let rows = containers(ContainerRuntime::Podman, PODMAN_PS);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].name, "edge-proxy");
        assert_eq!(rows[0].state, "running");
        assert_eq!(rows[0].ports, "127.0.0.1:8443->443/tcp");
        assert_eq!(rows[0].created_at, "2026-08-21 08:39:51");
        assert_eq!(rows[1].state, "exited");
    }

    #[test]
    fn nerdctl_ps_is_read_as_one_object_per_line() {
        let rows = containers(ContainerRuntime::Nerdctl, NERDCTL_PS);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[1].id, "a3f9c2d1e8b7");
        assert_eq!(rows[1].state, "paused");
        assert_eq!(rows[1].status, "Up 5 minutes (Paused)");
    }

    #[test]
    fn wslc_ps_numbers_become_states_and_ports() {
        let rows = containers(ContainerRuntime::Wslc, WSLC_PS);
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0].state, "running");
        assert_eq!(rows[0].ports, "127.0.0.1:18888->8888/tcp");
        assert_eq!(rows[0].created_at, "2026-08-24 11:40:32");
        assert_eq!(rows[1].state, "exited");
        assert_eq!(rows[2].ports, "");
    }

    #[test]
    fn image_sizes_arrive_as_text_or_as_bytes_and_leave_as_text() {
        let rows = images(DOCKER_IMAGES);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].repository, "nginx");
        assert_eq!(rows[0].tag, "1.27");
        assert_eq!(rows[0].size, "192MB");
        assert_eq!(rows[0].created_at, "2026-08-24 09:00:00");

        let rows = images(PODMAN_IMAGES);
        assert_eq!(rows[0].size, "178.3MB", "a byte count should be human readable");
        let rows = images(WSLC_IMAGES);
        assert_eq!(rows[1].repository, "redis");
        assert_eq!(rows[1].tag, "7");
        assert_eq!(rows[1].size, "49.6MB");
    }

    #[test]
    fn images_without_a_tag_are_shown_where_a_person_would_look_for_one() {
        let rows = images("{\"ID\":\"abc\",\"Repository\":\"\",\"Tag\":\"\"}\n");
        assert_eq!(rows[0].repository, "<none>");
        assert_eq!(rows[0].tag, "<none>");
    }

    #[test]
    fn stats_sentences_become_numbers() {
        let rows = stats(DOCKER_STATS);
        assert_eq!(rows.len(), 2);
        let first = &rows[0];
        assert_eq!(first.id, "7c1a2b3c4d5e");
        assert_eq!(first.cpu_percent, 0.42);
        assert_eq!(first.memory_usage, 1_462_763);
        assert!((first.memory_limit as f64 - 16.0 * 1024.0 * 1024.0 * 1024.0).abs() < 1024.0);
        assert_eq!(first.memory_percent, 0.01);
        assert_eq!(first.network_input, 74_600);
        assert_eq!(first.network_output, 0);
        assert_eq!(first.pids, 1);
    }

    #[test]
    fn podman_stats_are_read_from_the_separate_input_and_output_fields() {
        let rows = stats(PODMAN_STATS);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].name, "edge-proxy");
        assert_eq!(rows[0].block_input, 4096);
        assert_eq!(rows[0].block_output, 8192);
        assert_eq!(rows[0].network_input, 1024);
        assert_eq!(rows[0].network_output, 2048);
    }

    #[test]
    fn docker_inspect_is_read_from_its_pascal_case_fields() {
        let detail = detail(DOCKER_INSPECT).unwrap();
        assert_eq!(detail.id, "7c1a2b3c4d5e");
        assert_eq!(detail.name, "web");
        assert_eq!(detail.image, "nginx:1.27");
        assert_eq!(detail.state, "running");
        assert_eq!(detail.exit_code, Some(0));
        assert!(!detail.oom_killed);
        assert_eq!(detail.pid, 4211);
        assert_eq!(detail.restart_policy, "unless-stopped");
        assert_eq!(detail.entrypoint, "/docker-entrypoint.sh");
        assert_eq!(detail.command, "nginx -g daemon off;");
        assert_eq!(detail.work_dir, "/usr/share/nginx/html");
        assert_eq!(detail.user, "nginx");
        assert_eq!(detail.network_mode, "bridge");
        assert_eq!(detail.ip, "172.18.0.4");
        assert_eq!(detail.gateway, "172.18.0.1");
        assert_eq!(detail.started_at, "2026-08-24 01:15:03");
        // A published port and an exposed-but-unpublished one: only the first is a port mapping.
        assert_eq!(detail.ports.len(), 1);
        assert_eq!(detail.ports[0].container_port, "80");
        assert_eq!(detail.ports[0].host_port, "8080");
        assert_eq!(detail.mounts.len(), 1);
        assert!(detail.mounts[0].read_only);
        assert_eq!(detail.env, vec!["MODE=fast", "TZ=UTC"]);
        assert!(detail.raw.contains("\"Id\""));
    }

    #[test]
    fn oci_inspect_is_read_from_its_lowercase_fields() {
        let detail = detail(WSLC_INSPECT).unwrap();
        assert_eq!(detail.id, "0c137eb750f2");
        assert_eq!(detail.name, "edge-proxy");
        assert_eq!(detail.state, "running");
        assert_eq!(detail.pid, 991);
        assert!(!detail.oom_killed);
        assert_eq!(detail.ip, "172.20.0.7");
        assert_eq!(detail.gateway, "172.20.0.1");
        assert_eq!(detail.restart_policy, "always");
        assert_eq!(detail.ports.len(), 1);
        assert_eq!(detail.ports[0].container_port, "443");
        assert_eq!(detail.ports[0].host_port, "8443");
        assert_eq!(detail.mounts.len(), 1);
        assert!(!detail.mounts[0].read_only);
        assert_eq!(detail.env, vec!["EDGE=1"]);
    }

    #[test]
    fn inspect_that_is_not_an_array_is_an_error_and_not_an_empty_detail() {
        assert!(detail("not json").is_err());
        assert!(detail("{}").is_err());
        assert!(detail("[]").is_err());
    }

    #[test]
    fn history_prefers_the_relative_time_people_read() {
        let rows = image_history(DOCKER_HISTORY);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].id, "sha256:1111");
        assert_eq!(rows[0].created_by, "/bin/sh -c #(nop) ADD file:abc in /");
        assert_eq!(rows[0].size, "78.4MB");
        assert_eq!(rows[0].created_at, "2 weeks ago");
    }

    #[test]
    fn wslc_layers_come_out_of_the_inspect_in_newest_first_order() {
        let rows = image_layers_from_inspect(WSLC_IMAGE_INSPECT).unwrap();
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0].id, "sha256:cccc");
        assert_eq!(rows[2].id, "sha256:aaaa");
        assert!(image_layers_from_inspect("[]").is_err());
        assert!(image_layers_from_inspect("nonsense").is_err());
    }

    #[test]
    fn a_namespace_table_loses_its_header_and_keeps_the_order() {
        let names = namespaces(NERDCTL_NAMESPACES);
        assert_eq!(names, vec!["default", "k8s.io", "build"]);
    }

    #[test]
    fn docker_info_and_version_fill_the_overview() {
        let info = runtime_info(ContainerRuntime::Docker, Some(DOCKER_INFO), Some(DOCKER_VERSION));
        assert_eq!(info.runtime, "docker");
        assert_eq!(info.client_version, "28.4.2");
        assert_eq!(info.server_version, "28.4.1");
        assert_eq!(info.server_component, "Engine");
        assert_eq!(info.storage_driver, "overlayfs");
        assert_eq!(info.cgroup_driver, "cgroupfs");
        assert_eq!(info.cgroup_version, "2");
        assert_eq!(info.os, "Docker Desktop");
        assert_eq!(info.arch, "x86_64");
        assert_eq!(info.kernel, "6.6.87.2-microsoft-standard-WSL2");
        assert_eq!(info.cpus, 16);
        assert_eq!(info.memory, 16 * 1024 * 1024 * 1024);
        assert_eq!(info.containers_total, 3);
        assert_eq!(info.images_total, 7);
        assert_eq!(
            info.containers_by_state,
            vec![
                ContainerStateCount {
                    state: "running".to_owned(),
                    count: 1
                },
                ContainerStateCount {
                    state: "paused".to_owned(),
                    count: 1
                },
                ContainerStateCount {
                    state: "stopped".to_owned(),
                    count: 1
                },
            ]
        );
    }

    #[test]
    fn podman_info_is_read_through_its_nested_objects() {
        let info = runtime_info(ContainerRuntime::Podman, Some(PODMAN_INFO), Some(PODMAN_VERSION));
        assert_eq!(info.client_version, "5.2.3");
        assert_eq!(info.server_version, "5.2.3");
        assert_eq!(info.server_component, "Podman");
        assert_eq!(info.os, "ubuntu 24.04");
        assert_eq!(info.cgroup_version, "v2");
        assert_eq!(info.storage_driver, "overlay");
        assert_eq!(info.memory, 8 * 1024 * 1024 * 1024);
        assert_eq!(info.containers_total, 2);
        assert_eq!(info.images_total, 4);
    }

    #[test]
    fn nerdctl_reports_containerd_as_the_server_component() {
        let info = runtime_info(ContainerRuntime::Nerdctl, None, Some(NERDCTL_VERSION));
        assert_eq!(info.server_component, "containerd");
        assert_eq!(info.server_version, "2.0.2");
        assert_eq!(info.client_component, "nerdctl");
    }

    #[test]
    fn a_runtime_that_answers_nothing_still_has_a_name() {
        let info = runtime_info(ContainerRuntime::Wslc, None, None);
        assert_eq!(info.runtime, "wslc");
        assert_eq!(info.client_component, "wslc");
        assert_eq!(info.server_component, "wslc");
        assert!(info.client_version.is_empty());
    }

    #[test]
    fn a_bad_json_line_never_takes_the_rest_of_the_list_with_it() {
        let output = "not json\n{\"Names\":\"good\",\"State\":\"running\"}\n{\"Names\":\n";
        let rows = containers(ContainerRuntime::Podman, output);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].name, "good");
    }

    #[test]
    fn an_array_of_json_survives_a_trailing_newline_and_pretty_printing() {
        let output = "[\n  {\"Name\": \"one\", \"State\": 2},\n  {\"Name\": \"two\", \"State\": 3}\n]\n";
        let rows = containers(ContainerRuntime::Wslc, output);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].state, "running");
        assert_eq!(rows[1].state, "exited");
    }

    #[test]
    fn timestamps_from_each_shape_arrive_in_one_shape() {
        assert_eq!(
            normalize_timestamp("2026-08-24T01:15:03.123456789Z"),
            "2026-08-24 01:15:03"
        );
        assert_eq!(
            normalize_timestamp("2026-08-24 09:15:00 +0800 CST"),
            "2026-08-24 09:15:00"
        );
        assert_eq!(normalize_timestamp("0001-01-01T00:00:00Z"), "");
        assert_eq!(normalize_timestamp(""), "");
        assert_eq!(unix_timestamp(0), "1970-01-01 00:00:00");
        assert_eq!(unix_timestamp(1_787_571_632), "2026-08-24 11:40:32");
    }

    #[test]
    fn sizes_print_with_the_unit_a_person_expects() {
        assert_eq!(human_size(0), "0B");
        assert_eq!(human_size(512), "512B");
        assert_eq!(human_size(1024), "1.0KB");
        assert_eq!(human_size(187_000_000), "178.3MB");
        assert_eq!(parse_size("1.5GiB"), 1_610_612_736);
        assert_eq!(parse_size("2kB"), 2000);
        assert_eq!(parse_size("1234567"), 1_234_567);
        assert_eq!(parse_size("-"), 0);
    }

    #[test]
    fn only_the_visible_part_of_a_very_long_answer_is_parsed() {
        let mut output = String::from("[");
        for index in 0..20_000 {
            output.push_str(&format!("{{\"Name\":\"n{index}\",\"State\":2}},"));
        }
        output.push_str("{\"Name\":\"last\",\"State\":2}]");
        let rows = containers(ContainerRuntime::Wslc, &output);
        assert!(rows.len() <= MAX_ITEMS);
        assert!(!rows.is_empty());
    }

    #[test]
    fn an_oversized_image_environment_is_cut_rather_than_carried() {
        let mut env = String::new();
        for index in 0..400 {
            env.push_str(&format!("\"K{index}=V\","));
        }
        let raw = format!(
            "[{{\"Id\":\"abc\",\"Config\":{{\"Env\":[{}]}},\"State\":{{\"Status\":\"running\"}}}}]",
            env.trim_end_matches(',')
        );
        let detail = detail(&raw).unwrap();
        assert_eq!(detail.env.len(), MAX_ENV_ENTRIES);
    }

    #[test]
    fn the_network_list_folds_the_ls_and_the_inspect_answers() {
        let ls = concat!(
            "{\"Name\":\"bridge\",\"Driver\":\"bridge\",\"Scope\":\"local\",\"IPv6\":false,\"Internal\":false}\n",
            "{\"Name\":\"mem-net\",\"Driver\":\"bridge\",\"Scope\":\"local\",\"IPv6\":\"false\",\"Internal\":false}\n"
        );
        let inspect = concat!(
            "[",
            "{\"Name\":\"bridge\",\"IPAM\":{\"Config\":[{\"Subnet\":\"172.17.0.0/16\",\"Gateway\":\"172.17.0.1\"}]},",
            "\"Containers\":{\"abc\":{\"Name\":\"web\"},\"def\":{\"Name\":\"api\"}},\"EnableIPv6\":false},",
            "{\"Name\":\"mem-net\",\"IPAM\":{\"Config\":[{\"Subnet\":\"172.30.0.0/24\",\"Gateway\":\"172.30.0.1\",\"IPRange\":\"172.30.0.0/25\"}]},",
            "\"Containers\":{},\"EnableIPv6\":true}",
            "]"
        );
        let rows = networks(ls, inspect);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].name, "bridge");
        assert_eq!(rows[0].subnet, "172.17.0.0/16");
        assert_eq!(rows[0].gateway, "172.17.0.1");
        assert_eq!(rows[0].containers, 2);
        assert!(!rows[0].ipv6);
        assert_eq!(rows[1].name, "mem-net");
        assert_eq!(rows[1].subnet, "172.30.0.0/24");
        assert_eq!(rows[1].ip_range, "172.30.0.0/25");
        assert_eq!(rows[1].containers, 0);
        assert!(
            rows[1].ipv6,
            "the inspect's EnableIPv6 answers where the ls prints a string"
        );
        // A network the inspect never answered still shows, with nothing to draw under it.
        let degraded = networks(ls, "");
        assert_eq!(degraded.len(), 2);
        assert_eq!(degraded[0].containers, 0);
        assert!(degraded[0].subnet.is_empty());
        // And the names the inspect call should carry.
        assert_eq!(network_names(ls), vec!["bridge".to_owned(), "mem-net".to_owned()]);
    }

    #[test]
    fn the_removal_guardrail_reads_the_count_and_refuses_a_network_that_did_not_answer() {
        let inspect = "[{\"Name\":\"mem-net\",\"Containers\":{\"abc\":{\"Name\":\"web\"},\"def\":{\"Name\":\"api\"}}}]";
        assert_eq!(network_container_count(inspect, "mem-net").unwrap(), 2);
        assert_eq!(
            network_container_count(inspect, "mem-net ").unwrap(),
            2,
            "the name is compared the way the argv was trimmed"
        );
        assert!(network_container_count(inspect, "other-net").is_err());
    }

    /// The drawer's read: the same fold the row does, plus the id and the containers, whose
    /// addresses carry a prefix length the row's question never sees.
    #[test]
    fn the_network_detail_becomes_the_row_plus_its_containers_by_name_and_address() {
        let inspect = concat!(
            "[{\"Name\":\"mem-net\",\"Id\":\"8f2b1c\",\"Driver\":\"bridge\",\"Scope\":\"local\",",
            "\"IPAM\":{\"Config\":[{\"Subnet\":\"172.30.0.0/24\",\"Gateway\":\"172.30.0.1\",\"IPRange\":\"172.30.0.0/25\"}]},",
            "\"EnableIPv6\":true,\"Internal\":true,",
            "\"Containers\":{",
            "\"aaa111\":{\"Name\":\"web\",\"IPv4Address\":\"172.30.0.2/24\"},",
            "\"bbb222\":{\"Name\":\"api\",\"IPv4Address\":\"172.30.0.3/24\"}",
            "}}]"
        );
        let detail = network_detail(inspect, "mem-net").unwrap();
        assert_eq!(detail.name, "mem-net");
        assert_eq!(detail.id, "8f2b1c");
        assert_eq!(detail.driver, "bridge");
        assert_eq!(detail.scope, "local");
        assert_eq!(detail.subnet, "172.30.0.0/24");
        assert_eq!(detail.gateway, "172.30.0.1");
        assert_eq!(detail.ip_range, "172.30.0.0/25");
        assert!(detail.ipv6);
        assert!(detail.internal);
        assert_eq!(detail.attached.len(), 2);
        assert_eq!(detail.attached[0].id, "aaa111");
        assert_eq!(detail.attached[0].name, "web");
        assert_eq!(
            detail.attached[0].ipv4_address, "172.30.0.2",
            "the prefix length is the subnet's business, not the row's"
        );
        assert_eq!(detail.attached[1].name, "api");

        // A container whose entry carries no address is still listed: it is attached, and leaving
        // it out would make the drawer's list shorter than the count beside it.
        let bare = network_detail("[{\"Name\":\"mem-net\",\"Containers\":{\"ccc\":{}}}]", "mem-net").unwrap();
        assert_eq!(bare.attached.len(), 1);
        assert_eq!(bare.attached[0].id, "ccc");
        assert!(bare.attached[0].name.is_empty());
        assert!(bare.attached[0].ipv4_address.is_empty());

        // A network with nothing on it answers an empty list rather than a refusal.
        let empty = network_detail("[{\"Name\":\"mem-net\",\"Containers\":{}}]", "mem-net").unwrap();
        assert!(empty.attached.is_empty());

        // A name the inspect never answered is a refusal: the drawer was opened for one network.
        assert!(network_detail(inspect, "other-net").is_err());
    }

    #[test]
    fn an_address_keeps_its_own_colons_and_loses_only_the_prefix_length() {
        assert_eq!(without_prefix_length("172.17.0.2/16"), "172.17.0.2");
        assert_eq!(
            without_prefix_length("fd00::2/64"),
            "fd00::2",
            "a split on ':' would eat the address itself"
        );
        assert_eq!(
            without_prefix_length("172.17.0.2"),
            "172.17.0.2",
            "an address that carries no length is handed back as printed"
        );
        assert_eq!(
            without_prefix_length("fd00::2"),
            "fd00::2",
            "the last colon is an IPv6 separator, not a length"
        );
        assert_eq!(
            without_prefix_length("172.17.0.2/xx"),
            "172.17.0.2/xx",
            "something after the slash that is not a length is not stripped off"
        );
    }

    #[test]
    fn the_disk_reading_becomes_four_rows_and_a_type_word_nobody_names_is_dropped() {
        let rows = disk_usage(DOCKER_SYSTEM_DF);
        assert_eq!(rows.len(), 4, "{rows:?}");
        assert_eq!(rows[0].kind, ContainerDiskUsageKind::Images);
        assert_eq!(rows[0].count, 8);
        assert_eq!(rows[0].size, 1_634_000_000, "the engine's decimal gigabytes, as bytes");
        assert_eq!(
            rows[0].reclaimable, 1_200_000_000,
            "the percentage share is prose, not part of the number"
        );
        assert_eq!(rows[1].kind, ContainerDiskUsageKind::Containers);
        assert_eq!(rows[2].kind, ContainerDiskUsageKind::Volumes);
        assert_eq!(rows[3].kind, ContainerDiskUsageKind::BuildCache);

        let unknown = disk_usage(
            "{\"Type\":\"Containerd Snapshots\",\"Count\":\"1\",\"Size\":\"1B\",\"Reclaimable\":\"0B\",\"Active\":\"1\"}",
        );
        assert!(
            unknown.is_empty(),
            "a section this build does not draw is dropped, not invented into a row"
        );
    }

    #[test]
    fn volume_rows_carry_what_the_listing_printed_and_no_row_without_a_name() {
        let rows = volumes(DOCKER_VOLUMES, "");
        assert_eq!(rows.len(), 4, "{rows:?}");
        assert_eq!(rows[0].name, "site-data");
        assert_eq!(rows[0].driver, "local");
        assert_eq!(rows[0].mountpoint, "/var/lib/docker/volumes/site-data/_data");
        assert_eq!(rows[0].size, "1.5GB");
        assert_eq!(rows[0].created_at, "2026-11-10T10:00:00+08:00");
        // The daemon that answers without sizes and dates still lists its volumes: the absent
        // reading is empty, and the page draws a dash rather than a zero.
        assert_eq!(rows[2].name, "legacy");
        assert!(rows[2].size.is_empty());
        assert!(rows[2].created_at.is_empty());
        assert_eq!(rows[3].driver, "nfs");
        // With no mount table read at all, every row says nothing holds it — which is what lets a
        // removal through, and what the engine's own refusal corrects if it disagrees.
        assert!(rows.iter().all(|row| row.containers.is_empty()));
    }

    /// The reference list: which containers mount which named volumes, read from one mount table.
    #[test]
    fn the_mount_table_names_the_containers_holding_each_volume_and_ignores_binds() {
        let listing = concat!(
            "{\"Name\":\"site-data\",\"Driver\":\"local\",\"Mountpoint\":\"/var/lib/docker/volumes/site-data/_data\"}\n",
            "{\"Name\":\"logs\",\"Driver\":\"local\",\"Mountpoint\":\"/var/lib/docker/volumes/logs/_data\"}\n",
            "{\"Name\":\"spare\",\"Driver\":\"local\",\"Mountpoint\":\"/var/lib/docker/volumes/spare/_data\"}\n"
        );
        let mounts = concat!(
            // Two volumes, one of them twice, plus a bind that must not become a volume row.
            "aaa111|site-data:/usr/share/nginx/html,/host/code:/app,site-data:/backup\n",
            // A container with nothing mounted prints an empty table.
            "bbb222|\n",
            "ccc333|logs:/var/log/nginx\n"
        );
        let rows = volumes(listing, mounts);
        assert_eq!(rows.len(), 3);
        assert_eq!(
            rows[0].containers,
            vec!["aaa111".to_owned()],
            "one container mounting the same volume twice is one reference, and a bind names no volume"
        );
        assert_eq!(rows[1].containers, vec!["ccc333".to_owned()]);
        assert!(
            rows[2].containers.is_empty(),
            "a volume nothing mounts says so, which is the remove-able state"
        );

        // A container id that names nothing mounted, and a Windows-style bind whose drive letter
        // looks like a source: neither invents a volume reference.
        let odd = "ddd444|C:\\data:/in/container\n";
        let rows = volumes(listing, odd);
        assert!(rows.iter().all(|row| row.containers.is_empty()));
    }

    #[test]
    fn a_prune_answer_becomes_the_objects_it_named_and_the_bytes_it_gave_back() {
        let report = prune_report("Deleted Containers:\n4d1a1d0c8bd0\n6c5d0b5f3e2a\n\nTotal reclaimed space: 57.9MB\n");
        assert_eq!(report.reclaimed, 57_900_000);
        assert_eq!(report.deleted, vec!["4d1a1d0c8bd0", "6c5d0b5f3e2a"]);

        let volumes_report = prune_report("Deleted Volumes:\ncache-vol\n\nTotal reclaimed space: 1.5GB\n");
        assert_eq!(volumes_report.deleted, vec!["cache-vol"]);
        assert_eq!(volumes_report.reclaimed, 1_500_000_000);

        let cache_report =
            prune_report("Deleted build cache objects:\nx2nc0zvcigq0\n\nTotal reclaimed space: 209.7MB\n");
        assert_eq!(cache_report.deleted, vec!["x2nc0zvcigq0"]);
        assert_eq!(cache_report.reclaimed, 209_700_000);

        // Nothing to delete is an answer, not a failure: zero bytes, no objects, no error.
        let nothing = prune_report("Total reclaimed space: 0B\n");
        assert!(nothing.deleted.is_empty());
        assert_eq!(nothing.reclaimed, 0);
        // An answer that was cut mid-sentence still reads what it managed to say.
        assert_eq!(prune_report("").reclaimed, 0);
    }

    #[test]
    fn the_compose_list_folds_the_ls_and_the_labelled_ps_answers() {
        let ls = concat!(
            "{\"Name\":\"web\",\"Status\":\"running(2)\",\"ConfigFiles\":\"/root/app/compose.yml\"}\n",
            "{\"Name\":\"stack\",\"Status\":\"exited(1)\",\"ConfigFiles\":\"/root/stack/compose.yml\"}\n"
        );
        let ps = concat!(
            "{\"Labels\":{\"com.docker.compose.project\":\"web\",\"com.docker.compose.service\":\"api\"}}\n",
            "{\"Labels\":{\"com.docker.compose.project\":\"web\",\"com.docker.compose.service\":\"api\"}}\n",
            "{\"Labels\":{\"com.docker.compose.project\":\"web\",\"com.docker.compose.service\":\"worker\"}}\n",
            "{\"Labels\":{\"com.docker.compose.project\":\"stack\",\"com.docker.compose.service\":\"db\"}}\n",
            "{\"Labels\":{}}\n"
        );
        let rows = compose_projects(ls, ps);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].name, "web");
        assert_eq!(rows[0].status, "running(2)");
        assert_eq!(rows[0].config_files, "/root/app/compose.yml");
        assert_eq!(rows[0].services, 2, "the same service twice is one service");
        assert_eq!(rows[0].containers, 3);
        assert_eq!(rows[1].name, "stack");
        assert_eq!(rows[1].services, 1);
        assert_eq!(rows[1].containers, 1);
    }

    #[test]
    fn the_compose_list_reads_the_label_sentence_the_plugin_prints() {
        // The Compose plugin's `ps` prints `Labels` as the comma-joined sentence, not an object:
        // this is the shape the real machine printed, trimmed of its unrelated labels.
        let ls = "{\"Name\":\"mem-compose-test\",\"Status\":\"running(1)\",\"ConfigFiles\":\"/root/mem-compose-test/nginx/docker-compose.yml\"}
".to_owned();
        let ps = concat!(
            "{\"ID\":\"5ecc\",\"Names\":\"mem-compose-test-nginx-1\",\"State\":\"running\",",
            "\"Labels\":\"com.docker.compose.config-hash=c3902,",
            "com.docker.compose.project.config_files=/root/mem-compose-test/nginx/docker-compose.yml,",
            "com.docker.compose.project=mem-compose-test,",
            "com.docker.compose.service=nginx,",
            "maintainer=NGINX Docker Maintainers\"}
"
        );
        let rows = compose_projects(&ls, ps);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].services, 1);
        assert_eq!(rows[0].containers, 1);
        assert_eq!(rows[0].status, "running(1)");
    }

    #[test]
    fn the_compose_ps_answer_becomes_service_rows() {
        let ps = concat!(
            "{\"ID\":\"abc\",\"Name\":\"web-api-1\",\"Service\":\"api\",\"State\":\"running\",\"Health\":\"healthy\",\"Status\":\"Up 2 minutes\"}\n",
            "{\"ID\":\"def\",\"Name\":\"web-db-1\",\"Service\":\"db\",\"State\":\"exited\",\"Status\":\"Exited (0)\"}\n"
        );
        let rows = compose_services(ps);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].name, "web-api-1");
        assert_eq!(rows[0].service, "api");
        assert_eq!(rows[0].state, "running");
        assert_eq!(rows[0].health, "healthy");
        assert_eq!(rows[1].state, "exited");
        assert!(rows[1].health.is_empty(), "a field the row does not carry stays absent");
    }
    #[test]
    fn the_registry_settings_read_the_real_machines_info_shapes() {
        // The field names are the ones the machine printed on 2026-11-20: PascalCase proxy keys at
        // the top level and the mirror list under `RegistryConfig`. An unset proxy is an empty
        // string, and a daemon with no mirrors answers the empty shape.
        let info = concat!(
            "{\"HttpProxy\":\"\",\"HttpsProxy\":\"\",\"NoProxy\":\"\",",
            "\"RegistryConfig\":{\"InsecureRegistryCIDRs\":[\"127.0.0.0/8\"],",
            "\"IndexConfigs\":{\"docker.io\":{\"Name\":\"docker.io\",\"Mirrors\":[\"https://docker.gmssh.com/\"]}},",
            "\"Mirrors\":[\"https://docker.gmssh.com/\",\"https://dockerhub.icu/\"]}}"
        );
        let settings = registry_settings(info);
        assert_eq!(
            settings.mirrors,
            vec![
                "https://docker.gmssh.com/".to_owned(),
                "https://dockerhub.icu/".to_owned()
            ]
        );
        assert_eq!(settings.http_proxy, "");
        assert_eq!(settings.https_proxy, "");
        assert_eq!(settings.no_proxy, "");

        let quiet = registry_settings("{\"Containers\":13}");
        assert!(quiet.mirrors.is_empty());
        assert_eq!(quiet, ContainerRegistrySettings::default());
    }

    #[test]
    fn the_registry_settings_read_a_proxy_that_is_actually_set() {
        let info = concat!(
            "{\"HttpProxy\":\"http://proxy.lan:3128\",\"HttpsProxy\":\"http://proxy.lan:3128\",",
            "\"NoProxy\":\"localhost,127.0.0.1\",\"RegistryConfig\":{\"Mirrors\":[]}}"
        );
        let settings = registry_settings(info);
        assert_eq!(settings.http_proxy, "http://proxy.lan:3128");
        assert_eq!(settings.https_proxy, "http://proxy.lan:3128");
        assert_eq!(settings.no_proxy, "localhost,127.0.0.1");
        assert!(settings.mirrors.is_empty());
    }

    #[test]
    fn the_local_digests_are_the_pull_records_the_inspect_names() {
        let inspect = concat!(
            "[{\"Id\":\"sha256:a7dbc319b1438115a207e11930dc4bb3e643dcb3ec0bdd694bb36cd8fad289ec\",",
            "\"RepoTags\":[\"busybox:1.37\"],",
            "\"RepoDigests\":[\"busybox@sha256:a7dbc319b1438115a207e11930dc4bb3e643dcb3ec0bdd694bb36cd8fad289ec\"]}]"
        );
        assert_eq!(
            repo_digests(inspect),
            vec!["busybox@sha256:a7dbc319b1438115a207e11930dc4bb3e643dcb3ec0bdd694bb36cd8fad289ec".to_owned()]
        );
        assert!(
            repo_digests("not json at all").is_empty(),
            "an unparseable inspect carries no digests"
        );
    }

    #[test]
    fn the_imagetools_answer_names_the_digest_outright() {
        let output = concat!(
            "Name:      docker.gmssh.com/library/busybox:1.37
",
            "MediaType: application/vnd.oci.image.index.v1+json
",
            "Digest:    sha256:a7dbc319b1438115a207e11930dc4bb3e643dcb3ec0bdd694bb36cd8fad289ec
",
            "
",
            "Manifests: 
"
        );
        assert_eq!(
            imagetools_digest(output),
            Some("sha256:a7dbc319b1438115a207e11930dc4bb3e643dcb3ec0bdd694bb36cd8fad289ec".to_owned())
        );
        assert_eq!(imagetools_digest("an error from the CLI"), None);
    }

    #[test]
    fn the_manifest_answer_names_a_digest_only_for_a_bare_manifest() {
        // A bare manifest comes as one object whose descriptor names the pull digest.
        let bare = concat!(
            "{\"Ref\":\"docker.example/app:1@sha256:66a6306db78bf2dbf3487f293aa8d6990d8e506fdffab9cc43fe422becf886e4\",",
            "\"Descriptor\":{\"mediaType\":\"application/vnd.oci.image.manifest.v1+json\",",
            "\"digest\":\"sha256:66a6306db78bf2dbf3487f293aa8d6990d8e506fdffab9cc43fe422becf886e4\",\"size\":610}}"
        );
        assert_eq!(
            manifest_inspect_digest(bare),
            Some("sha256:66a6306db78bf2dbf3487f293aa8d6990d8e506fdffab9cc43fe422becf886e4".to_owned())
        );

        // A list comes as an array of per-platform manifests, and none of their digests is the
        // digest a pull records — the honest answer here is nothing.
        let list = concat!(
            "[{\"Ref\":\"docker.example/app:1@sha256:66a6306db78bf2dbf3487f293aa8d6990d8e506fdffab9cc43fe422becf886e4\",",
            "\"Descriptor\":{\"digest\":\"sha256:66a6306db78bf2dbf3487f293aa8d6990d8e506fdffab9cc43fe422becf886e4\"}}]"
        );
        assert_eq!(manifest_inspect_digest(list), None);
    }

    #[test]
    fn an_event_line_names_its_kind_action_and_container_whatever_the_dialect() {
        // Docker's modern shape: the action in `Action`, the ids under `Actor`.
        let docker = container_event(concat!(
            "{\"status\":\"start\",\"id\":\"7c1a2b3c4d5e\",\"Type\":\"container\",",
            "\"Actor\":{\"ID\":\"7c1a2b3c4d5e\",\"Attributes\":{\"name\":\"web\",\"image\":\"nginx:1.27\"}}}"
        ))
        .expect("a docker event line parses");
        assert_eq!(docker.event_type, "container");
        assert_eq!(docker.action, "start");
        assert_eq!(docker.id, "7c1a2b3c4d5e");
        assert_eq!(docker.name, "web");

        // Podman's shape: the name sits at the top level and there is no kind word.
        let podman = container_event("{\"status\":\"die\",\"id\":\"abc123\",\"name\":\"queue\"}")
            .expect("a podman event line parses");
        assert_eq!(podman.event_type, "");
        assert_eq!(podman.action, "die");
        assert_eq!(podman.id, "abc123");
        assert_eq!(podman.name, "queue");

        // A non-container kind is still answered: filtering by kind is the view's decision.
        let image = container_event(
            "{\"Type\":\"image\",\"Action\":\"pull\",\"Actor\":{\"ID\":\"sha256:abc\",\"Attributes\":{}}}",
        )
        .expect("an image event line parses");
        assert_eq!(image.event_type, "image");
        assert_eq!(image.action, "pull");
    }

    #[test]
    fn an_event_line_that_names_nothing_is_dropped() {
        assert_eq!(container_event(""), None, "a trailing partial line");
        assert_eq!(container_event("not json at all"), None);
        assert_eq!(
            container_event("{}"),
            None,
            "an event with no id names nothing to follow"
        );
    }
}
