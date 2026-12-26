# FN8DC BAR Map Editor

![FN8DC BAR Map Editor showing an example map](mapEditorTestMap.JPG)

**[Watch the editor tutorial on YouTube](https://www.youtube.com/watch?v=CSe7Blh2JzI)** for a walkthrough of all the editor's features.

The editor opens **Kiesbecken**, a procedurally generated 4 × 4 test map with two fixed start positions and eight metal spots. Choose **New Map** to create your own project or **Open SD7** to load an existing Beyond All Reason map.

## Run the editor locally

On Windows, double-click **Start BAR Map Editor.cmd**. The launcher checks the [requirements](#requirements) and uses working tools that are already available. If something is missing, it asks before downloading or installing it and shows the source and destination. Press Enter or answer **N** to decline. Approved setup changes go under `.tools/editor-runtime/` inside this checkout. The launcher preserves existing Python and Node.js installations and the system `PATH`.

The command window stays open while the editor runs in your default browser. If a launch window is already running the current version, the launcher reopens the browser at the same address. After an update or a previous background start, it waits for active requests, then runs the server in the new launch window. When upgrading from a version that predates this launcher, close the old server window once.

To stop the editor and release the port, close its command window with **×**. Let any import or export finish first. You can also press **Ctrl+C** in the server window or double-click **Stop BAR Map Editor.cmd**. Closing the browser tab leaves the editor running.

If you prefer manual setup, install the requirements and run `npm ci` in the repository root. Start the server with:

    python serve_editor.py

To stop it from a terminal, run **python serve_editor.py --stop**. If you started it on a custom port, pass the same **--port** to the stop command.

Use **BAR Path** to select your BAR installation or its data directory for map and model previews. The editor saves the path locally. An explicit `--bar-data` argument takes precedence. You can also pass `--port`, `--compiler` and `--seven-zip` to the server.

English is the default interface language. Select **Deutsch** in the top bar to switch to German. Changing languages reloads the current map. Saved drafts stay in the same browser.

## Create and edit a map

Choose **New Map** to set the map name, short name, author and description. Set width and depth up to 32 × 32, the height range, base height, water level, base texture and wind limits. The default size is 16 × 16. **Metal Settings** lets you set the metal factor and extractor radius. A new map starts flat and has no metal spots. You can add two fixed 1v1 start positions along the longer axis. Each new map has its own local draft, accessible at its project URL in the same browser.

### Metal spots, start positions and map details

- **Place Spot (M)** adds a metal spot on click. In **Select (V)** mode, click a spot to select it or drag it to move it. You can enter X and Z in the sidebar or remove the selected spot. Spots snap to the centers of the 16-unit metal grid cells.
- Under **Metal Spots → Mex Texture**, **Automatically Paint Under Mexes** overlays the selected material on the base texture. The defaults are **Metal**, **80% Edge Hardness**, and **65% Shape**. Edge hardness controls the transition into the surrounding ground. Shape ranges from round at 0% to highly irregular at 100%. The texture follows the spots and is included in the SD7 export.
- Set a selected spot's **Metal Value** or **T1 Target**. For a target, the editor picks the closest metal value from 0 to 255. The estimate assumes a T1 extractor at the center. The 3D view also shows value and income above each spot.
- **Start Position (S)** places a start position. Drag an existing position or edit its coordinates in the sidebar. Kiesbecken needs at least two start positions.
- **Map Details** edits the map name, short name and description. It also lets you adjust the metal factor, extractor radius and wind limits. The draft and the exported `mapinfo.lua` store these fields. BAR uses the custom map name. The editor adds an edit identifier to the default name.
- Under **Map Details → Game Rules**, **Unit Speed** sets the top speed of mobile units across the map. The slider ranges from 25% to 500%, and the number field accepts up to 10,000%. The default is 100%. Other values are exported as a synced Lua gadget that calls BAR's Unit Attributes API and are restored on reimport.

### Terrain tools

- **Raise (1)**, **Lower (2)** and **Smooth (3)** edit the terrain on click or drag. Use the toolbar controls to set radius and strength. Hold the mouse button to repeat the stroke. **Undo** or **Ctrl+Z** reverses the last stroke in the current session.
- **Paint Texture Too** can be enabled separately for Raise, Lower, Smooth and Level. The same stroke paints areas where the height changes. It supports built-in and custom textures, follows the brush shape and strength, and undoes painting and sculpting together.
- **Ramp (5)** connects two terrain heights with a constant slope. Drag from the start to the end. The 3D view shows the resulting terrain and slope as you drag. While the ramp is the most recent edit, you can drag the **S** and **E** handles and adjust width, side hardness and both transition lengths. **Ramp Texture** follows the handles, width and transitions at full BAR texture resolution. Areas the ramp no longer covers recover their previous paint. The SD7 includes the final heightmap and textures.
- **Spline (6)** adds a node at the active end each time you click terrain. Click the other end to continue from there, or click the line to insert a node. Select a node and press **Delete** to remove it. Choose **Sharp Corners**, **Smooth** or **Bézier**. Bézier mode displays the selected node's handles. Drag the nodes and handles to shape the spline.
- A spline can raise or lower the existing terrain in **Relative** mode, use a uniform **Fixed Height**, or interpolate **Per-Node Height**. Per-node height starts from the terrain height at the clicked position. Adjust **Node Height** or drag the ↕ handle above the node to see changes live. **Width** controls the middle. **Soft Edge** sets the transition width per side in map units, with zero giving a hard edge. **Scale Edge With Node** uses the local node scale. **Edge Noise** adds variation with adjustable strength, scale and contrast. **Node Width** and the side handles set the local width, which interpolates between nodes.
- A spline's **Texture** paints its center and **Transition Texture** paints its sides. Both preview at full BAR resolution while dragging. The transition defaults to sand. **Slope Rock** is excluded from painted areas. You can edit the last spline until you start a new one or perform another terrain operation. The export includes its heights and textures.
- **Shape** shows built-in and imported brush previews. **Crater** makes a rim with a clear center, **Rock Steps** creates terraces, and **Channels** cuts wavy furrows. Other shapes include **Rock Spire**, **Mesa**, **Twin Peaks**, **Scree Field**, **Crescent Dune**, **Debris Fan**, **Escarpment**, **Cross Fissures**, **Lava Flow** and **Basalt Columns**. Brush shape and rotation apply to terrain, texture and rock-mask strokes. Live mirroring reflects both.
- **Contrast** adjusts the strength profile of all brush shapes. Values below 100% soften the transition. Values above 100% emphasize bright areas and suppress dark areas. The terrain brush shows a colored preview under the cursor.
- **Random Brush Rotation** rotates each stamp as you drag, including imported PNG shapes. A mirrored stamp uses the same rotation in every copy. **Follow Cursor** aligns the brush with motion across the terrain. **Direction Distance** defaults to 64 map units and defines both the minimum travel to begin the stroke and the cursor trail length used for ongoing alignment. **Angle Offset** is added to the direction of motion. At +90°, the brush runs across that direction.
- **Import Brush PNG** adds a shape to the browser's local library. White applies full strength, gray applies partial strength, and black or transparent pixels leave the terrain untouched. The aspect ratio is preserved. The same radius, strength and rotation controls apply.
- **Height Range** sets minimum and maximum in map units. Kiesbecken starts at 24 to 800. Changing the range preserves absolute terrain heights to the precision of the 16-bit grid. The new range must cover the existing terrain. It is saved in the draft and written relative to the water level on export.

### Textures and water

- **Texture (T)** paints grass, soil, sand, rock or metal onto the map. Radius and strength control size and opacity. Texture strokes can be undone, stay anchored during resizes and are included in the exported base texture.
- New maps start with a fine-grained base texture and full BAR paint resolution. **Paint Resolution** offers 64, 128, 256 or 512 pixels per map unit per axis. The brush preview always uses full BAR resolution. At 512 pixels, editing also writes directly at full BAR resolution. Changing the resolution retains fine strokes. The editor stores only painted tiles and exports them at full resolution. Reimport older custom textures if you need their original resolution for fine strokes.
- **Import Map Image** centers an image at its original aspect ratio. The base texture shows through uncovered and transparent areas. **Align Map Image** lets you move, rotate and scale it uniformly. **Show Full Resolution in 3D** switches between the original and the faster preview, which is the default. Export applies the alignment to the original image. A properly aligned 16,384 × 16,384 image can be exported at full resolution on a 32 × 32 map.
- **Export Editor Detail Textures** adds seamless close-up detail for grass, sand, soil and rock. The mask follows texture strokes, the rock-face mask and automatic mex texture. Older projects and imported images are classified by color. Imported SD7 maps retain their own details by default. Enable this option to replace them at export.
- Under **Texture → Texture Creator**, use the seven built-in material patterns as templates. Each exposes its own parameters, such as crack width and stone density for rock, or vein width and oxidation for metal. **Custom Texture** can blend two base pattern layers in six modes and combine two independent detail patterns. You can tint, distort and rotate the tile. Preview **Combined**, **Base** or **Detail**.
- **Add to Editor** saves the tiles in the map draft and the recipe in the browser's shared **Texture Library**. The gallery previews let you edit textures or add them to other maps. SD7 exports contain the recipes and identify the materials used. On import, used materials appear directly in the paint palette with their tile size and rotation, even in a fresh browser. Other stored recipes are available in the library. You can update a texture or save it as a copy. Updates affect the base texture and relief of previously painted areas. Overlapping strokes use the stored material coverage.
- When you open an SD7, the 3D view loads the original SMT texture resolution. Toggle **Show Imported Texture at Full Resolution** to use the faster grid preview. The full view displays pixels from the BAR file with its original texture compression.
- **Show Detail Textures in 3D** is on by default. Select an imported base texture and choose **Import Detail Texture** to assign a tiled grayscale relief. Detail tile size, strength and rotation are independent for each imported texture. Changes appear in the preview and are saved with the project. With detail export enabled, custom details are baked into the high-resolution SD7 base texture.
- Slope rock, beaches, seabed and automatic mex textures use full BAR texture resolution in the 3D view and the SD7 export. **Paint Resolution** controls manual painting.
- In **Automatic Textures**, **Slope Rock** is enabled by default for new maps. Rock is opaque between **From** and **To**, with a fade beyond both limits. At 0° transition the edge is hard. The default range is 25° to 90° with a 10° transition. It uses actual terrain slope, updates on height changes and is included in the exported texture blend. The painted base texture shows through when the effect is disabled.
- **Coastal Beach** follows the waterline and defaults to **Beach Sand**. The beach extends 120 map units onto land and 112 into the water with a 100-unit transition. **Max. Height Above Water** defaults to 45 units and fades sand out below that height with the same transition width. Leave it blank for no height limit. **Max. Slope** restricts the beach to flatter shores. **Angle Transition** fades the sand up to that limit, with a default range of 25° to 35°. The generated **Seabed Texture** lies beneath the near-shore sand. The **Beach Mask** affects both. Both follow water and terrain changes and are included in the SD7 texture blend.
- **Water** adjusts the water level across the map's height range. Its number field accepts decimals. The 3D view colors flooded areas blue and shows water depth under the cursor. The exported heights are relative to the Recoil water surface at Y = 0. [Recoil Lua API](https://recoilengine.org/docs/lua-api/)

### Navigation, passability and projection

- Drag open terrain to rotate the camera, right-drag to pan and scroll to zoom. In top view, you can also pan with the left button. The preview exaggerates heights by a factor of 1.65. Export uses the actual heights.
- **Passability** overlays a terrain check for a unit or movement class from the local BAR installation. Filter units by faction, type and search text. The overlay marks passable areas, steep slopes and water that is too shallow or too deep. **Water Depth** compares the minimum depths for shallow and deep draft. The display tracks terrain and water level. The movement profile's footprint determines whether a passage is wide enough. **Too Narrow** marks passable cells where part of the footprint is on unsuitable terrain. BAR checks obstacles and pathfinding. [Recoil movement definitions](https://github.com/beyond-all-reason/RecoilEngine/wiki/Move-Definitions)
- **Project** imports an OBJ or GLB with embedded, uncompressed geometry as a height template. Use **Move**, **Rotate** and **Scale** on the gizmo. The rings rotate, colored handles scale along individual model axes, and the white center handle scales uniformly. In Move mode, click terrain to set X and Z. You can also enter position, XYZ rotation and scale numerically.
- **Project Terrain** takes the uppermost model surface at each covered heightmap point. Select **Lower Only**, **Raise Only** or **Raise and Lower**. Projection respects the map's height limits. **Ctrl+Z** undoes it. The model stays available in the browser for the session, and the draft and SD7 store the resulting terrain.
- **Texture for Changed Terrain** paints the projected area. The live preview, undo and SD7 export include both height and texture changes. **Exclude Slope Rock From Projected Area** masks automatic rock wherever projection changes the height. Outside that area, the existing slope mask applies. With no existing mask, automatic rock still applies to slopes outside the projection.

### Resizing and mirroring

- **Map Size** sets width and depth independently to even values between 2 and 32. The center anchor grows or shrinks both sides of each affected axis evenly. A corner anchor fixes that corner and moves the opposite edges. The dialog previews both outlines and reports cropped spots and relocated start positions. New areas extend the height and texture of the adjoining edge. **Undo Resize** is available until the next edit.
- **Mirror** copies terrain and base texture from one half to the other. **Corner (Quarter)** fills the three other quarters. Click the source in top view. **Smoothing per Side** controls the transition in map units along the axes, with 0 giving a hard edge. Metal spots and fixed starts can also be mirrored. Imported maps have options to mirror SMF and FeaturePlacer objects and start boxes in `mapconfig/map_startboxes.lua`. Start boxes are clipped at the source boundary and written into the SD7. Separate BAR lobby start boxes use the lobby's map metadata. [BAR map metadata](https://github.com/beyond-all-reason/maps-metadata/issues/605)
- **Rotatable Mirror Axis** reflects across a line at the selected angle from the horizontal. **Point Reflection** rotates the source half by 180° around the center. Both support live mirroring.
- **Ring (Rotation)** repeats a source sector for 5 to 32 players. One off-center start point in the source sector can generate one start per player. If the result would be invalid, the editor preserves existing starts and applies the other selected changes. Object, start and metal positions form complete rings if all copies fit on the map. The export rebuilds the terrain texture for the rotated sectors from the editor grid. A separately imported map image is rotated at the higher export resolution.
- **Live Mirroring** can mirror terrain tools, objects, metal spots and start positions independently. Terrain mirroring covers brushes, ramps, splines and model projections, including previews and paint. Ramps and splines stay linked to their mirrored copies during edits. You can place from any mirrored region if every destination is free. Disabling live mirroring stops repetition for future edits.
- Dragging or deleting an object in a linked group moves or deletes all copies. A move is applied only if all targets are free and inside the map. Drafts preserve links, and the editor recognizes complete groups from older drafts using the active symmetry. Metal value can be shared across a group. For a T1 target, the editor picks a separate value for each spot and suggests a metal factor using the spot with the lowest capacity.

## Edit an existing SD7 map

1. Choose **Open SD7** and select a map from `Beyond-All-Reason/data/maps` or another directory. The editor supports archives up to 256 MiB with `mapinfo.lua`, one SMF map, and its SMT files, at sizes up to 32 × 32.
2. Edit terrain, base texture, water level, metal spots or fixed starts. **Map Size** offers the same anchors as on Kiesbecken. The export shifts and crops SMF objects, FeaturePlacer entries and start boxes. Large continuous metal deposits remain raster data. Map-specific Lua and additional texture masks can require separate adjustment after a resize.
3. Choose **Export SD7** to download the edited map with an edit identifier in its filename. The original archive is preserved. Reopening the same source file restores its local draft. The server stores imported source files and previews under `build/imports`.

## Export and test locally

Run this from the repository root to compile Kiesbecken and launch a local match against SimpleAI:

    python export_test_map.py --play

If your BAR installation is outside `../Beyond-All-Reason`, pass the path to its data directory with `--bar-data`. The script writes and verifies `build/bar_editor_kiesbecken_v0_1.sd7`, then installs it in BAR's maps directory. Recoil saves its test settings and log in a separate directory under build.

Omit `--play` for export only. With `--install`, the script also installs the archive and writes a launch script. An active test match can lock the installed file.

The SD7 contains `mapinfo.lua` and the compiled SMF and SMT files, including the minimap data. Browser export and `--install` also save a local lobby preview to `data/LuaMenu/Images/Minimaps`. Chobby locates it by map name and version. [BAR map file structure](https://www.beyondallreason.info/guide/mapping-1-file-structure-prerequisites)

## Requirements

- Python 3.10 or later with Pillow. If no suitable Python is available, the Windows launcher can download a project-local Python 3.14. Missing Pillow is installed in a private virtual environment after confirmation. [Python's Windows NuGet packages](https://docs.python.org/3.14/using/windows.html#the-nuget-org-packages) · [Pillow releases](https://pypi.org/project/pillow/)
- A browser with WebGL 2. Node.js with npm is needed only to set up Three.js. The launcher can download portable Node.js and install the locked Three.js version into a private folder while leaving your existing `node_modules/` in place. [Node.js LTS release](https://nodejs.org/en/blog/release/v24.24.0)
- PyMapConv v0.6.3 is required for operations that compile terrain or textures. The launcher can set it up on request. For manual setup, place `pymapconv.exe` and `nvdxt.exe` together under `.tools/pymapconv-v0.6.3`, or pass `--compiler` to select an existing copy. You can decline the download and still launch the editor. [PyMapConv v0.6.3](https://github.com/Beherith/springrts_smf_compiler/releases/tag/v0.6.3)
- SD7 import and export work without a separate 7-Zip installation. If the editor finds neither a cached portable copy nor an installed version, the first SD7 operation downloads the official portable console tool, verifies its checksum and saves it under `.tools/`. This first download uses the internet and Windows' built-in `tar.exe`. To prepare for offline use, run `python archive_tool.py` before disconnecting. Use `--seven-zip` to select an existing console executable. [Official 7-Zip release](https://github.com/ip7z/7zip/releases/tag/26.06)
- For `--play`, a BAR installation with Recoil and an existing `data/_script.txt` from an earlier local match. The script reads the installed game version from that file. Use `--bar-data` and `--engine` to select another installation or engine.

## Support and warranty

The editor is provided **as is**, without warranty of any kind, express or implied, to the extent permitted by applicable law. Support, bug fixes, and updates are provided at the maintainers' discretion. See the [editor license](LICENSE).

## License

The [FN8DC BAR Map Editor License 1.0](LICENSE) permits noncommercial use and development of the editor.

- **GitHub forks** created using the **Fork** button are allowed, including public, initially unchanged forks and GitHub's automatic source downloads. You may develop and share changes in the fork. Patches and pull requests can also contain bug fixes.
- **Every separate editor release** needs prior permission from the copyright holders. This applies to free releases, releases with new features and separately packaged releases offered from a GitHub fork. Examples include a package you create for download or an independently distributed editor project.
- The [Lua unit speed gadget](map_unit_speed.lua) is licensed under the [GNU General Public License, version 2 or later](LICENSES/GPL-2.0-or-later.txt). When the editor adds the gadget to a map, the exported Lua file includes the license notice and the full GPL v2 text.
- Third-party content carried over from an imported map is subject to its own licensing terms.

### Example of sharing a new feature from a fork

You add a new terrain brush in your public GitHub fork. You can share the fork directly with the community. Others can clone it or use GitHub's automatic source ZIP to try the brush for noncommercial purposes. The change can be shared without a merge into the main project.

If you want to offer the editor with the new brush as a separate release, such as a ZIP you package and upload under **GitHub Releases**, ask us for permission first. We can grant permission without merging the change.
