using UnityEngine;

namespace Threeport.Runtime
{
    /// <summary>Identifies a socket restored from a threeport asset sidecar.</summary>
    [DisallowMultipleComponent]
    public sealed class ThreeportSocket : MonoBehaviour
    {
        [SerializeField] private string key;
        [SerializeField] private string sourcePath;

        public string Key => key;
        public string SourcePath => sourcePath;

        public void Initialize(string socketKey, string path)
        {
            key = socketKey;
            sourcePath = path;
        }
    }
}
