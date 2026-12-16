"""Read the required stock files, transform only pinned versions, verify before writing."""

from hashlib import sha256
from io import BytesIO
from pathlib import Path
from tempfile import NamedTemporaryFile

from .asset import Asset, name_table
from .model import CORE, STOCK_PREFIX
from .pak import MOUNT, REGISTRY, Pak, build_pak, require


def dlc_path(content, name):
    return content / "DLC" / f"TS2Prototype-WindowsNoEditor-{name}.pak"


def check_hash(key, data, expected, report=False):
    actual = sha256(data).hexdigest()
    if report:
        print("OK" if actual == expected else "CHANGED", actual, key)
        return actual == expected
    require(actual == expected, f"Unsupported stock file: {key}\n"
            f"expected {expected}\nactual   {actual}\nReview the asset before porting the patch.")
    return True


def sources(content, target, *, report=False):
    """Report mode fingerprints unknown inputs without running their blueprint patch."""
    terms, assets = {}, {}
    matches = True
    with (content / "Paks" / CORE).open("rb") as stream:
        core = Pak(stream)
        for name, digest in target.core.items():
            key = "TS2Prototype/Content/Core/" + name + ".uasset"
            data = core.get(key)
            matches &= check_hash(key, data, digest, report)
            if not report:
                terms.update(name_table(data))
    with dlc_path(content, target.dlc).open("rb") as stream:
        stock = Pak(stream)
        require(stock.mount + STOCK_PREFIX == MOUNT, "DLC mount point changed")
        require(STOCK_PREFIX + target.registry not in stock.files, "Stock registry already exists")
        for name, path in target.paths.items():
            base = STOCK_PREFIX + target.plugin + "/" + path
            pair = []
            for ext, digest in zip((".uasset", ".uexp"), target.inputs[name], strict=True):
                data = stock.get(base + ext)
                matches &= check_hash(base + ext, data, digest, report)
                pair.append(data)
            if not report:
                assets[name] = Asset(*pair)
    require(matches, f"One or more {target.mod} inputs changed")
    return terms, assets


def build(content, target):
    terms, originals = sources(content, target)
    files = {target.registry: REGISTRY}
    for key, original in originals.items():
        result = target.patch(key, original, terms)
        path = target.plugin + "/" + target.paths[key]
        files[path + ".uasset"] = result.header
        files[path + ".uexp"] = result.body
    return build_pak(files, target.seed)


def unpack(data, target):
    """Verify the exact allowlist and re-read the assets that will be replayed."""
    pak = Pak(BytesIO(data))
    files = {target.registry: REGISTRY}
    assets = {}
    for name, path in target.paths.items():
        base = target.plugin + "/" + path
        header = files[base + ".uasset"] = pak.get(base + ".uasset")
        body = files[base + ".uexp"] = pak.get(base + ".uexp")
        assets[name] = Asset(header, body)
    pak.verify(files, target.seed)
    return assets


def verify(data, target):
    actual = sha256(data).hexdigest()
    require(actual == target.sha256, f"{target.filename} differs from release\n"
            f"expected {target.sha256}\nactual   {actual}")
    unpack(data, target)


def write_output(directory, content, target, data):
    directory = Path(directory).resolve()
    require(not directory.is_relative_to(content.resolve()), "Refusing to write inside game Content")
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / target.filename
    require(not path.is_symlink(), f"Refusing to replace a symlink: {path}")
    if path.exists() and path.read_bytes() == data:
        return path
    # Keep a good file intact if a build or disk write fails.
    with NamedTemporaryFile(dir=directory, suffix=".tmp", delete=False) as temp:
        pending = Path(temp.name)
    try:
        pending.write_bytes(data)
        require(pending.read_bytes() == data, "Output readback mismatch")
        pending.replace(path)
    finally:
        pending.unlink(missing_ok=True)
    return path
