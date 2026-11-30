`uint16-nodata.tif` is generated test data, 128 × 96 unsigned 16-bit values
`1000 + column * 200 + row * 40`, with a 20 × 12 nodata (zero) corner.
Its synthetic WGS84 transform starts at (10, 30) with 0.001-degree cells.
It contains no satellite imagery or private data.

`rgb-nodata.tif` uses the same dimensions/transform and nodata corner. Valid
pixels have RGB (0, 128, 0), with dataset nodata 0. GDAL's destination alpha must
keep these green pixels visible while masking pixels where all channels are 0.
