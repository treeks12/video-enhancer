Clearer text in motion and smoother scrolling

- Keep chat messages, captions and scoreboards easier to read during frame interpolation. IFRNet-S now checks fine detail in the original video frames and follows horizontal and vertical motion separately on WebGPU.
- Start interpolating sooner when scrolling through short videos in Firefox. Each new video measures its own frame rate, including when the next clip changes size or speed.
- Recover automatically if a new player stops reporting frame progress.

No new permissions or downloads are required. Very fast or diagonal motion can still distort text.
