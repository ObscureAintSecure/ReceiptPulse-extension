"""
Generate ReceiptPulse extension icons from the source icon file.
Run this script to create icon16.png, icon32.png, icon48.png, icon128.png

Requirements: pip install Pillow
"""

from PIL import Image
import os

def create_icons_from_source(source_path, output_dir, sizes):
    """Create icons at various sizes from a source image."""
    # Open source image
    source = Image.open(source_path)

    # Convert to RGBA if needed
    if source.mode != 'RGBA':
        source = source.convert('RGBA')

    # Get the bounding box of non-transparent content
    bbox = source.getbbox()
    if bbox:
        # Crop to content
        source = source.crop(bbox)

    # Make it square by adding padding
    width, height = source.size
    max_dim = max(width, height)

    # Create square canvas
    square = Image.new('RGBA', (max_dim, max_dim), (0, 0, 0, 0))

    # Paste source centered
    x = (max_dim - width) // 2
    y = (max_dim - height) // 2
    square.paste(source, (x, y), source)

    # Generate each size
    for size in sizes:
        # Use high-quality resampling
        resized = square.resize((size, size), Image.Resampling.LANCZOS)

        output_path = os.path.join(output_dir, f'icon{size}.png')
        resized.save(output_path, 'PNG')
        print(f"Created: {output_path}")

    return True

def main():
    # Get the directory of this script
    script_dir = os.path.dirname(os.path.abspath(__file__))
    images_dir = os.path.join(script_dir, 'images')

    # Source icon file (assets/ in the repo root), white version
    repo_root = os.path.dirname(script_dir)
    source_icon = os.path.join(repo_root, 'assets', 'receiptpulse-icon-white-large.png')

    if not os.path.exists(source_icon):
        print(f"Error: Source icon not found at {source_icon}")
        print("Please ensure assets/receiptpulse-icon-white-large.png exists.")
        return

    # Create images directory if it doesn't exist
    os.makedirs(images_dir, exist_ok=True)

    # Generate icons at required sizes
    sizes = [16, 32, 48, 128]
    create_icons_from_source(source_icon, images_dir, sizes)

    print("\nAll icons generated successfully!")
    print("Reload the extension in Chrome to see the new icons.")

if __name__ == '__main__':
    main()
