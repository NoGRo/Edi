using Edi.Core.Services;

namespace Edi.Core.Gallery.Index
{
    [GameConfig]
    public class GalleryBundlerConfig
    {
        public int MinRepeatDuration { get; set; } = 7000;
        public int RepeatDuration { get; set; } = 2000;
        public int SpacerDuration { get; set; } = 5000;
        private bool disableBundler;
        public bool DisableBundler
        {
            // Per-gallery bundles reuse the devices' existing on-demand loading.
            get => disableBundler || BundlePerGallery;
            set => disableBundler = value;
        }
        public bool BundlePerGallery { get; set; } = false;
    }
}
