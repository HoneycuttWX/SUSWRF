import datetime as dt
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from netCDF4 import Dataset
import numpy as np
from arhtmodelviewer import era5 as e, era5_input as inp
from arhtmodelviewer.geo import Lambert

class EraTest(unittest.TestCase):
    def test_hour(self):
        t = dt.datetime(2011,4,27,12,tzinfo=dt.timezone.utc)
        area=(34.,-88.,35.,-87.)
        levels=[p for p in e.LEVELS if p!=725][::-1]
        with tempfile.TemporaryDirectory() as tmp, patch.object(inp,'FOLDER',Path(tmp)):
            for stem,fields in [('pressure',inp.PL),('surface',inp.SL)]:
                with Dataset(str(Path(tmp)/(stem+'.nc')),'w') as ds:
                    dims=['valid_time','latitude','longitude']
                    coords=[[0,1], np.arange(35,33.9,-.25),np.arange(272,273.1,.25)]
                    if stem=='pressure':
                        dims.insert(1,'pressure_level')
                        coords.insert(1,levels)
                    for name,values in zip(dims,coords):
                        ds.createDimension(name,len(values))
                        ds.createVariable(name,'f8',(name,))[:]=values
                    ds['valid_time'].units='hours since 2011-04-27 11:00:00'
                    for key,name,_ in fields:
                        v=ds.createVariable(name,'f4',dims)
                        v[:]=dict(Z=9000,T=280,SPFH=.005,U=10,V=1,PSFC=100000,SOILGEO=980.665,T2=298,D2=290,U10=5,V10=4,PMSL=101300)[key]
                        if key=='T': v[1]=np.broadcast_to(np.array(levels)[:,None,None]*.1+200,(len(levels),5,5))
                        if key=='T2':v[1,4,:]=299
            data=e.fetch_hour(t,area,local=True)
            self.assertEqual(data['grid'],dict(lat0=34.,lon0=-88.,d=.25))
            self.assertEqual(data['sfc'][2,0,0],299)
            self.assertAlmostEqual(data['sfc'][1,0,0],100,places=3)
            self.assertAlmostEqual(data['levels'][1,e.LEVELS.index(725),0,0],272.54,places=1)
            with self.assertRaisesRegex(ValueError,'lacks'):
                e.fetch_hour(t+dt.timedelta(hours=1),area,local=True)
            with self.assertRaisesRegex(ValueError,'covering'):
                e.fetch_hour(t,(30,-88,35,-87),local=True)
            with patch.object(e,'fetch_hour',return_value=data),patch.object(e.Era5World,'_prefetch',lambda self:None):
                w=e.Era5World(Lambert(34.5,-87.5),t,{'hrrr':{'cycle':t.isoformat(),'hours':12,'local':True}})
                self.assertTrue(np.isfinite(w._surf(0)).all())
                for i in range(13):w._hour(i)
                self.assertEqual(len(w._hours),w.KEEP_HOURS)
                self.assertIn(12,w._hours)
