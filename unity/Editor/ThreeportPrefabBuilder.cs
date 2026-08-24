using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using Newtonsoft.Json.Linq;
using Threeport.Runtime;
using UnityEditor;
using UnityEngine;

namespace Threeport.Editor
{
    /// <summary>Builds a Unity Prefab from a validated threeport handoff trio.</summary>
    public static class ThreeportPrefabBuilder
    {
        private const string SupportedSchema = "0.1";
        private const string MenuPath = "Assets/threeport/Build Unity Prefab from GLB";

        [MenuItem(MenuPath, false, 2000)]
        private static void BuildFromSelection()
        {
            var glbPath = AssetDatabase.GetAssetPath(Selection.activeObject);
            if (!BuildFromGlb(glbPath, out _))
            {
                Debug.LogError("threeport: Unity Prefab build failed. Read the preceding error for the fix.");
            }
        }

        [MenuItem(MenuPath, true)]
        private static bool ValidateSelection()
        {
            var path = AssetDatabase.GetAssetPath(Selection.activeObject);
            return IsWritableGlbPath(path);
        }

        /// <summary>Entry point for Unity -executeMethod validation and CI.</summary>
        public static void BuildFromCommandLine()
        {
            var args = Environment.GetCommandLineArgs();
            var glbPath = ValueAfter(args, "-threeportGlb");
            if (string.IsNullOrWhiteSpace(glbPath))
            {
                Debug.LogError("threeport: pass -threeportGlb Assets/path/model.glb.");
                EditorApplication.Exit(2);
                return;
            }

            var success = BuildFromGlb(glbPath, out _);
            AssetDatabase.SaveAssets();
            AssetDatabase.Refresh(ImportAssetOptions.ForceSynchronousImport);
            EditorApplication.Exit(success ? 0 : 1);
        }

        public static bool BuildFromGlb(string glbPath, out string prefabPath)
        {
            prefabPath = string.Empty;
            try
            {
                glbPath = CanonicalAssetPath(NormalizeAssetPath(glbPath));

                var sidecarPath = Path.ChangeExtension(glbPath, ".asset.json");
                var reportPath = Path.ChangeExtension(glbPath, ".report.json");
                var sidecar = ReadJson(sidecarPath, "asset sidecar");
                var report = ReadJson(reportPath, "validation report");
                ValidateHandoff(glbPath, sidecar, report);

                AssetDatabase.ImportAsset(glbPath, ImportAssetOptions.ForceSynchronousImport);
                var source = AssetDatabase.LoadAssetAtPath<GameObject>(glbPath);
                if (source == null)
                {
                    throw new InvalidOperationException($"GLB did not import as a GameObject. Install a compatible Unity glTFast package and reimport '{glbPath}'.");
                }

                var instance = UnityEngine.Object.Instantiate(source);
                instance.name = Path.GetFileNameWithoutExtension(glbPath);
                var warnings = new List<string>();
                try
                {
                    var runtime = sidecar["runtime"] as JObject;
                    RestoreSockets(instance.transform, runtime?["sockets"] as JObject, warnings);
                    RestoreColliders(instance.transform, runtime?["colliders"] as JObject, warnings);

                    prefabPath = AssetDatabase.GenerateUniqueAssetPath(Path.ChangeExtension(glbPath, ".prefab"));
                    var saved = PrefabUtility.SaveAsPrefabAsset(instance, prefabPath);
                    if (saved == null)
                    {
                        throw new InvalidOperationException($"Unity could not save the generated Prefab at '{prefabPath}'.");
                    }
                }
                finally
                {
                    UnityEngine.Object.DestroyImmediate(instance);
                }

                AssetDatabase.SaveAssets();
                var summary = $"threeport: created {prefabPath}; sockets={CountComponents<ThreeportSocket>(prefabPath)}, colliders={CountColliders(prefabPath)}.";
                Debug.Log(summary + " Review Transform scale, collider dimensions, Rigidbody mass, axes, and materials in the Inspector.");
                foreach (var warning in warnings)
                {
                    Debug.LogWarning("threeport: " + warning);
                }
                return true;
            }
            catch (Exception error)
            {
                Debug.LogError("threeport: " + error.Message);
                return false;
            }
        }

        private static void ValidateAssetPath(string glbPath)
        {
            if (!glbPath.StartsWith("Assets/", StringComparison.OrdinalIgnoreCase) || !glbPath.EndsWith(".glb", StringComparison.OrdinalIgnoreCase))
            {
                throw new ArgumentException("Select a writable Assets/*.glb file; Package and absolute paths are not supported.");
            }

            var assetsRoot = Path.GetFullPath(Application.dataPath).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            var absolutePath = Path.GetFullPath(ToAbsolutePath(glbPath));
            var assetsPrefix = assetsRoot + Path.DirectorySeparatorChar;
            if (!absolutePath.StartsWith(assetsPrefix, StringComparison.OrdinalIgnoreCase))
            {
                throw new ArgumentException("The GLB must resolve under Unity's Application.dataPath; parent traversal and outside-project paths are not supported.");
            }
        }

        private static string CanonicalAssetPath(string glbPath)
        {
            ValidateAssetPath(glbPath);
            var assetsRoot = Path.GetFullPath(Application.dataPath).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            var absolutePath = Path.GetFullPath(ToAbsolutePath(glbPath));
            var relativePath = absolutePath.Substring(assetsRoot.Length + 1).Replace('\\', '/');
            return "Assets/" + relativePath;
        }

        private static bool IsWritableGlbPath(string glbPath)
        {
            try
            {
                CanonicalAssetPath(NormalizeAssetPath(glbPath));
                return true;
            }
            catch
            {
                return false;
            }
        }

        private static JObject ReadJson(string assetPath, string label)
        {
            var absolutePath = ToAbsolutePath(assetPath);
            if (!File.Exists(absolutePath))
            {
                throw new FileNotFoundException($"Missing {label} next to the GLB: '{assetPath}'.");
            }
            try
            {
                return JObject.Parse(File.ReadAllText(absolutePath));
            }
            catch (Exception error)
            {
                throw new InvalidDataException($"The {label} '{assetPath}' is not valid JSON: {error.Message}");
            }
        }

        private static void ValidateHandoff(string glbPath, JObject sidecar, JObject report)
        {
            ValidateSchema(sidecar, "asset sidecar");
            ValidateSchema(report, "validation report");

            var status = report["status"]?.Value<string>();
            if (status != "pass" && status != "warning")
            {
                throw new InvalidDataException($"Validation report status is '{status ?? "missing"}'. Fix the report before building a Prefab.");
            }
            var target = report["target"]?.Value<string>();
            if (!string.Equals(target, "unity", StringComparison.OrdinalIgnoreCase))
            {
                throw new InvalidDataException($"Validation report target is '{target ?? "missing"}', not 'unity'. Re-export with --target unity.");
            }
            var sidecarTarget = sidecar["target"]?.Value<string>();
            if (!string.Equals(sidecarTarget, "unity", StringComparison.OrdinalIgnoreCase))
            {
                throw new InvalidDataException($"Asset sidecar target is '{sidecarTarget ?? "missing"}', not 'unity'. Re-export the trio with --target unity.");
            }
            if (!string.Equals(sidecarTarget, target, StringComparison.OrdinalIgnoreCase))
            {
                throw new InvalidDataException($"Asset sidecar target '{sidecarTarget}' does not match validation report target '{target}'. Keep the threeport trio together.");
            }
            var gltfErrors = report["validation"]?["gltf"]?["errors"]?.Value<int>() ?? 0;
            if (gltfErrors > 0)
            {
                throw new InvalidDataException($"Validation report contains {gltfErrors} glTF error(s). Fix the GLB before building a Prefab.");
            }

            var coordinates = sidecar["coordinates"] as JObject;
            if (coordinates == null || !string.Equals(coordinates["unit"]?.Value<string>(), "meter", StringComparison.OrdinalIgnoreCase))
            {
                throw new InvalidDataException("Sidecar coordinates.unit must be 'meter'; no unit conversion is guessed by the Unity package.");
            }
            if (!string.Equals(coordinates["handedness"]?.Value<string>(), "right", StringComparison.OrdinalIgnoreCase))
            {
                throw new InvalidDataException("Sidecar coordinates.handedness must be 'right'; re-export with threeport's glTF coordinate contract.");
            }
            if (!string.Equals(coordinates["upAxis"]?.Value<string>(), "Y", StringComparison.OrdinalIgnoreCase))
            {
                throw new InvalidDataException("Sidecar coordinates.upAxis must be 'Y'; re-export with threeport's glTF coordinate contract.");
            }
            var scale = coordinates["metersPerSourceUnit"]?.Value<float>() ?? 0;
            if (!IsFinitePositive(scale))
            {
                throw new InvalidDataException("Sidecar coordinates.metersPerSourceUnit must be a finite number greater than zero.");
            }

            var expectedHash = report["artifact"]?["sha256"]?.Value<string>();
            if (!string.IsNullOrWhiteSpace(expectedHash))
            {
                var actualHash = Sha256(ToAbsolutePath(glbPath));
                if (!string.Equals(expectedHash, actualHash, StringComparison.OrdinalIgnoreCase))
                {
                    throw new InvalidDataException("The GLB hash does not match report.artifact.sha256; the threeport trio is stale or mixed.");
                }
            }
        }

        private static void ValidateSchema(JObject json, string label)
        {
            var schema = json["schemaVersion"]?.Value<string>();
            if (!string.Equals(schema, SupportedSchema, StringComparison.Ordinal))
            {
                throw new InvalidDataException($"Unsupported {label} schemaVersion '{schema ?? "missing"}'. Supported version: {SupportedSchema}.");
            }
        }

        private static void RestoreSockets(Transform root, JObject sockets, List<string> warnings)
        {
            if (sockets == null) return;
            foreach (var property in sockets.Properties())
            {
                var reference = property.Value as JObject;
                var transform = ResolveReference(root, reference, $"socket '{property.Name}'", warnings);
                if (transform == null) throw new InvalidDataException($"Socket '{property.Name}' could not be resolved in the imported GLB; Prefab generation stopped.");
                var marker = transform.GetComponent<ThreeportSocket>() ?? transform.gameObject.AddComponent<ThreeportSocket>();
                marker.Initialize(property.Name, reference?["path"]?.Value<string>() ?? transform.name);
            }
        }

        private static void RestoreColliders(Transform root, JObject colliders, List<string> warnings)
        {
            if (colliders == null) return;
            foreach (var property in colliders.Properties())
            {
                var entry = property.Value as JObject;
                var data = entry?["data"] as JObject;
                if (data == null)
                {
                    throw new InvalidDataException($"Collider '{property.Name}' has no data object; Prefab generation stopped.");
                }
                var type = data["type"]?.Value<string>()?.ToLowerInvariant();
                var supported = type == "box" || type == "sphere" || type == "capsule";
                var reference = entry?["node"] as JObject;
                var transform = ResolveReference(root, reference, $"collider '{property.Name}'", warnings);
                if (transform == null && supported)
                {
                    throw new InvalidDataException($"Collider '{property.Name}' could not be resolved in the imported GLB; Prefab generation stopped.");
                }

                if (transform == null) continue;
                var isTrigger = data["isTrigger"]?.Value<bool>() ?? false;
                switch (type)
                {
                    case "box":
                        var box = transform.gameObject.AddComponent<BoxCollider>();
                        box.center = ReadUnityOffset(data["offset"], $"collider '{property.Name}' offset");
                        box.size = ReadPositiveVector3(data["size"] ?? data["scale"], $"collider '{property.Name}' size");
                        box.isTrigger = isTrigger;
                        break;
                    case "sphere":
                        var sphere = transform.gameObject.AddComponent<SphereCollider>();
                        sphere.center = ReadUnityOffset(data["offset"], $"collider '{property.Name}' offset");
                        sphere.radius = ReadPositive(data["radius"], $"collider '{property.Name}' radius");
                        sphere.isTrigger = isTrigger;
                        break;
                    case "capsule":
                        var capsule = transform.gameObject.AddComponent<CapsuleCollider>();
                        capsule.center = ReadUnityOffset(data["offset"], $"collider '{property.Name}' offset");
                        capsule.radius = ReadPositive(data["radius"], $"collider '{property.Name}' radius");
                        capsule.height = ReadPositive(data["height"], $"collider '{property.Name}' height");
                        capsule.direction = ReadDirection(data["direction"], $"collider '{property.Name}' direction");
                        capsule.isTrigger = isTrigger;
                        break;
                    default:
                        warnings.Add($"Collider '{property.Name}' uses unsupported type '{type ?? "missing"}' and was skipped. Only box, sphere, and capsule are supported.");
                        break;
                }
            }
        }

        private static Transform ResolveReference(Transform root, JObject reference, string label, List<string> warnings)
        {
            if (reference == null)
            {
                warnings.Add($"{label} has no node reference and was skipped.");
                return null;
            }

            var path = reference["path"]?.Value<string>();
            var fromPath = string.IsNullOrWhiteSpace(path) ? null : ResolvePath(root, path);
            if (fromPath != null) return fromPath;

            var name = reference["name"]?.Value<string>();
            var matches = string.IsNullOrWhiteSpace(name)
                ? Array.Empty<Transform>()
                : root.GetComponentsInChildren<Transform>(true).Where(item => item.name == name).ToArray();
            if (matches.Length == 1)
            {
                warnings.Add($"{label} path '{path ?? "missing"}' was not found; unique name '{name}' was used.");
                return matches[0];
            }

            var suffix = matches.Length == 0 ? "no matching Transform" : $"{matches.Length} matching Transforms";
            warnings.Add($"{label} could not resolve path '{path ?? "missing"}' or name '{name ?? "missing"}' ({suffix}); it was skipped.");
            return null;
        }

        private static Transform ResolvePath(Transform root, string path)
        {
            var current = root;
            if (string.IsNullOrEmpty(path)) return current;
            foreach (var segment in path.Split('/'))
            {
                var hash = segment.LastIndexOf('#');
                if (hash <= 0 || !int.TryParse(segment.Substring(hash + 1), out var index) || index < 0 || index >= current.childCount)
                {
                    return null;
                }
                var expectedName = Uri.UnescapeDataString(segment.Substring(0, hash));
                var child = current.GetChild(index);
                if (child.name != expectedName) return null;
                current = child;
            }
            return current;
        }

        private static Vector3 ReadVector3(JToken value, Vector3 fallback, string label)
        {
            if (value == null) return fallback;
            if (value is not JArray array || array.Count != 3)
            {
                throw new InvalidDataException($"{label} must be an array of three finite numbers.");
            }
            var result = new Vector3(ReadFinite(array[0], label), ReadFinite(array[1], label), ReadFinite(array[2], label));
            return result;
        }

        private static Vector3 ReadUnityOffset(JToken value, string label)
        {
            var gltfOffset = ReadVector3(value, Vector3.zero, label);
            // threeport stores offsets in glTF/Three.js right-handed local space; glTFast negates X for Unity.
            return new Vector3(-gltfOffset.x, gltfOffset.y, gltfOffset.z);
        }

        private static Vector3 ReadPositiveVector3(JToken value, string label)
        {
            var result = ReadVector3(value, Vector3.zero, label);
            if (result.x <= 0 || result.y <= 0 || result.z <= 0) throw new InvalidDataException($"{label} must contain only values greater than zero.");
            return result;
        }

        private static float ReadPositive(JToken value, string label)
        {
            var result = ReadFinite(value, label);
            if (result <= 0) throw new InvalidDataException($"{label} must be greater than zero.");
            return result;
        }

        private static int ReadDirection(JToken value, string label)
        {
            var result = value?.Value<int>() ?? 1;
            if (result < 0 || result > 2) throw new InvalidDataException($"{label} must be 0 (X), 1 (Y), or 2 (Z).");
            return result;
        }

        private static float ReadFinite(JToken value, string label)
        {
            if (value == null || (value.Type != JTokenType.Integer && value.Type != JTokenType.Float))
            {
                throw new InvalidDataException($"{label} must contain finite numeric values.");
            }

            try
            {
                var result = value.Value<float>();
                if (IsFinite(result)) return result;
            }
            catch (Exception error) when (error is FormatException || error is InvalidCastException || error is OverflowException)
            {
                // Report the same input error below.
            }

            throw new InvalidDataException($"{label} must contain finite numeric values.");
        }

        private static bool IsFinitePositive(float value) => IsFinite(value) && value > 0;
        private static bool IsFinite(float value) => !float.IsNaN(value) && !float.IsInfinity(value);

        private static string NormalizeAssetPath(string path) => path.Replace('\\', '/').Trim();

        private static string ToAbsolutePath(string assetPath)
        {
            var projectRoot = Directory.GetParent(Application.dataPath)?.FullName ?? throw new InvalidOperationException("Unity project root could not be resolved.");
            return Path.GetFullPath(Path.Combine(projectRoot, assetPath.Replace('/', Path.DirectorySeparatorChar)));
        }

        private static string Sha256(string path)
        {
            using var stream = File.OpenRead(path);
            using var hash = SHA256.Create();
            return BitConverter.ToString(hash.ComputeHash(stream)).Replace("-", string.Empty).ToLowerInvariant();
        }

        private static string ValueAfter(string[] args, string key)
        {
            var index = Array.IndexOf(args, key);
            return index >= 0 && index + 1 < args.Length ? args[index + 1] : null;
        }

        private static int CountComponents<T>(string prefabPath) where T : Component
        {
            var prefab = AssetDatabase.LoadAssetAtPath<GameObject>(prefabPath);
            return prefab == null ? 0 : prefab.GetComponentsInChildren<T>(true).Length;
        }

        private static int CountColliders(string prefabPath)
        {
            var prefab = AssetDatabase.LoadAssetAtPath<GameObject>(prefabPath);
            return prefab == null ? 0 : prefab.GetComponentsInChildren<Collider>(true).Length;
        }
    }
}
