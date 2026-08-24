"""Import a GLB in Blender and write a small machine-readable structural report."""

import argparse
import json
import sys

import bpy


def arguments() -> argparse.Namespace:
    values = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    return parser.parse_args(values)


def main() -> None:
    args = arguments()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    result = bpy.ops.import_scene.gltf(filepath=args.input)
    if "FINISHED" not in result:
        raise RuntimeError(f"glTF importer returned {result}")

    meshes = [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]
    if not meshes:
        raise RuntimeError("Imported scene contains no mesh objects")
    triangles = 0
    for obj in meshes:
        obj.data.calc_loop_triangles()
        triangles += len(obj.data.loop_triangles)

    report = {
        "status": "pass",
        "blenderVersion": bpy.app.version_string,
        "objects": len(bpy.context.scene.objects),
        "meshes": len(meshes),
        "materials": len(bpy.data.materials),
        "triangles": triangles,
        "objectNames": sorted(obj.name for obj in bpy.context.scene.objects),
    }
    with open(args.output, "w", encoding="utf-8") as handle:
        json.dump(report, handle, ensure_ascii=False, indent=2)


if __name__ == "__main__":
    main()
