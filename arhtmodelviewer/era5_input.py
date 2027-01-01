"""Read hourly regular-grid ERA5 NetCDF from the project. No network or arbitrary paths."""
from pathlib import Path

import numpy as np

from . import PROJECT

FOLDER = PROJECT / "era5-input"
# Output key, CDS short name, ARCO name
PL = (("Z","z","geopotential"),("T","t","temperature"),("SPFH","q","specific_humidity"),
      ("U","u","u_component_of_wind"),("V","v","v_component_of_wind"))
SL = (("PSFC","sp","surface_pressure"),("SOILGEO","z","geopotential_at_surface"),
      ("T2","t2m","2m_temperature"),("D2","d2m","2m_dewpoint_temperature"),
      ("U10","u10","10m_u_component_of_wind"),("V10","v10","10m_v_component_of_wind"),
      ("PMSL","msl","mean_sea_level_pressure"))


def read_hour(valid, area):
    from netCDF4 import Dataset, date2index
    result = {}
    south, west, north, east = area
    for stem, fields in (("pressure", PL), ("surface", SL)):
        path = FOLDER / (stem + ".nc")
        if not path.is_file():
            raise ValueError(f"Missing era5-input/{path.name}. Supply pressure.nc and surface.nc together.")
        with Dataset(str(path)) as ds:
            def var(*names):
                for name in names:
                    if name in ds.variables:
                        return ds[name]
                raise ValueError(f"{path.name} needs {names[0]}")

            time = var("valid_time", "time")
            try:
                record = date2index(valid, time, select="exact")
            except (ValueError, IndexError) as exc:
                raise ValueError(f"{path.name} lacks {valid:%Y-%m-%d %HZ}") from exc
            lat, lon = var("latitude","lat"), var("longitude","lon")
            yy = np.asarray(lat[:],float)
            xx = west + np.round((np.asarray(lon[:],float) - west + 1e-4) % 360 - 1e-4, 6)      # eastward from the west edge
            def subset(values, low, high):
                idx = np.flatnonzero((values >= low-1e-5) & (values <= high+1e-5))
                idx = idx[np.argsort(values[idx])]
                if (idx.size < 2 or values[idx[0]] > low+1e-5 or values[idx[-1]] < high-1e-5
                        or not np.allclose(np.diff(values[idx]), .25, atol=1e-5)):
                    raise ValueError(f"{path.name} needs a 0.25 degree grid covering S/W/N/E {area}")
                return idx

            i, j = subset(yy,south,north), subset(xx,west,east)
            dims = [lat.dimensions[0], lon.dimensions[0]]
            indices = {time.dimensions[0]: int(record), dims[0]: i, dims[1]: j}
            if fields is PL:
                level = var("pressure_level","level","isobaricInhPa")
                levels = np.asarray(level[:],float)
                if getattr(level,'units','').lower() == 'pa':
                    levels /= 100
                if (not np.isfinite(levels).all() or np.any(levels <= 0) or levels.min()>100
                        or levels.max()<1000 or len(np.unique(levels)) != len(levels)):
                    raise ValueError("ERA5 requires distinct pressure levels spanning 1000 to 100 hPa")
                dims.insert(0,level.dimensions[0])
                indices[dims[0]] = slice(None)
                grid = yy[i],xx[j]
            elif not (np.allclose(grid[0],yy[i]) and np.allclose(grid[1],xx[j])):
                raise ValueError("Surface and pressure grids differ")
            for names in fields:
                v = var(*names)
                order = [d for d in v.dimensions if d in dims]
                if (set(order)!=set(dims) or any(d not in indices and ds.dimensions[d].size>1 for d in v.dimensions)
                        or (time.dimensions[0] not in v.dimensions and names[0]!='SOILGEO')):
                    raise ValueError(f"Unexpected dimensions for {v.name} in {path.name}")
                a = v[tuple(indices.get(d,0) for d in v.dimensions)]
                a = np.ma.asarray(a,dtype=float).filled(np.nan).transpose([order.index(d) for d in dims])
                if not np.isfinite(a).all():
                    raise ValueError(f"Missing data for {v.name} at {valid:%Y-%m-%d %HZ}")
                result[names[0]] = a
    return grid[0], grid[1], levels, result

