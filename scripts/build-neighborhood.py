"""Original RescueRelay architecture. Blender -b --python scripts/build-neighborhood.py.
Dimensions are miniature design units; these are not real organization premises.
"""
import bpy, math, pathlib, hashlib, json
OUT=pathlib.Path(__file__).resolve().parents[1]/'public/models/rescue'
OUT.mkdir(parents=True,exist_ok=True)
def mat(name,c,metal=0,rough=.72):
 m=bpy.data.materials.new(name);m.diffuse_color=(*c,1);m.use_nodes=True
 p=m.node_tree.nodes.get('Principled BSDF');p.inputs['Base Color'].default_value=(*c,1);p.inputs['Roughness'].default_value=rough;p.inputs['Metallic'].default_value=metal
 return m
cream=mat('Limestone',(.77,.72,.59));sage=mat('Sage mineral plaster',(.36,.49,.39));forest=mat('Forest enamel',(.055,.17,.12),.15);glass=mat('Smoked blue glazing',(.12,.24,.27),.35,.26)
white=mat('Warm porcelain',(.9,.87,.77));roof=mat('Zinc roof',(.23,.3,.28),.35);wood=mat('Thermowood',(.42,.25,.12));rubber=mat('Rubber',(.045,.052,.05));amber=mat('Warm brass lamps',(.9,.63,.24),.3)
terra=mat('Terracotta canvas',(.65,.25,.13));tile=mat('Clay roof',(.43,.19,.105));brick=mat('Soft brick',(.56,.39,.29));leaf=mat('Garden foliage',(.23,.37,.18));concrete=mat('Board formed concrete',(.58,.61,.55))
def box(n,p,s,m,bevel=.018):
 bpy.ops.mesh.primitive_cube_add(size=1,location=p);o=bpy.context.object;o.name=n;o.dimensions=s
 bpy.ops.object.transform_apply(location=False,rotation=False,scale=True);o.data.materials.append(m)
 if bevel:
  mod=o.modifiers.new('Light catching edge','BEVEL');mod.width=bevel;mod.segments=2;bpy.context.view_layer.objects.active=o;bpy.ops.object.modifier_apply(modifier=mod.name)
 return o
def cylinder(n,p,r,d,m,vertices=16):
 bpy.ops.mesh.primitive_cylinder_add(vertices=vertices,radius=r,depth=d,location=p);o=bpy.context.object;o.name=n;o.data.materials.append(m);return o
def text(label,p,size=.2):
 bpy.ops.object.text_add(location=p,rotation=(math.pi/2,0,0));o=bpy.context.object;o.name='Architectural signage';o.data.body=label;o.data.align_x='CENTER';o.data.size=size;o.data.extrude=.001;o.data.resolution_u=4;o.data.materials.append(white);bpy.ops.object.convert(target='MESH')
def clear():
 bpy.ops.object.select_all(action='SELECT');bpy.ops.object.delete(use_global=False)
def window(x,y,z,w=1,h=1.2):
 box('Recessed window frame',(x,y,z),(w,.12,h),white)
 box('Glazing',(x,y-.075,z),(w-.12,.035,h-.12),glass,.006)
 box('Window mullion',(x,y-.1,z),(.045,.03,h-.12),white,.004)
 box('Stone sill',(x,y-.12,z-h/2),(w+.13,.26,.08),cream)
def lamp(x,y,z):
 box('Wall sconce',(x,y,z),(.15,.16,.29),forest);box('Warm diffuser',(x,y-.09,z),(.1,.02,.2),amber,.006)
def steps(x,y,w):
 for i in range(3):box('Entrance step',(x,y-i*.19,.05+i*.055),(w,.65-i*.17,.1+i*.11),concrete,.015)
def planter(x,y,w=.65):
 box('Oak planter',(x,y,.3),(w,.55,.5),wood)
 box('Herbs',(x,y,.62),(w-.1,.45,.25),leaf,.09)
def hvac(x,y,z):
 box('Heat pump',(x,y,z),(.8,.6,.38),white)
 for i in range(5):box('Grille',(x,y-.31,z-.12+i*.055),(.65,.018,.02),roof,0)
 cylinder('Exhaust fan',(x,y,z+.2),.22,.025,roof)
def pitched_roof(x,y,z,w,d,rise,m):
 a=math.atan2(rise,d/2);length=math.sqrt((d/2)**2+rise**2)
 for sign in [-1,1]:
  o=box('Pitched roof plane',(x,y+sign*d/4,z+rise/2),(w+.25,length+.12,.12),m);o.rotation_euler.x=-sign*a
  for dx in range(int(w/.24)):
   o=box('Standing roof seam',(x-w/2+.12+dx*.24,y+sign*d/4,z+rise/2+.07),(.025,length+.08,.025),m,.005);o.rotation_euler.x=-sign*a
 # Filled gables prevent hollow roof ends.
 verts=[(-w/2,-d/2,0),(-w/2,d/2,0),(-w/2,0,rise),(w/2,-d/2,0),(w/2,d/2,0),(w/2,0,rise)]
 mesh=bpy.data.meshes.new('Gable');mesh.from_pydata(verts,[],[(0,1,2),(3,5,4)]);o=bpy.data.objects.new('Limestone gable',mesh);bpy.context.collection.objects.link(o);o.location=(x,y,z);o.data.materials.append(cream)
def export(name):
 bpy.ops.object.select_all(action='SELECT');bpy.context.view_layer.objects.active=bpy.context.selected_objects[0];bpy.ops.object.join()
 o=bpy.context.object;bpy.ops.object.transform_apply(location=True,rotation=True,scale=True)
 path=OUT/(name+'.glb');bpy.ops.export_scene.gltf(filepath=str(path),export_format='GLB',export_yup=True,export_animations=False)
 clear();bpy.ops.import_scene.gltf(filepath=str(path));assert len(bpy.context.scene.objects)>0
 return {'file':path.name,'bytes':path.stat().st_size,'sha256':hashlib.sha256(path.read_bytes()).hexdigest(),'reimport':'passed'}
receipts=[]
for name,awning in [('restaurant',terra),('restaurant-green',forest)]:
 clear();box('Stone plinth',(-.35,0,.14),(4.8,3.8,.28),cream)
 box('Cafe facade',(-.35,0,1.5),(4.5,3.4,2.75),cream)
 for x in [-1.85,-.45,.95]:window(x,-1.72,1.24,1.18,1.65)
 box('Cornice',(-.35,0,2.9),(4.72,3.6,.16),white)
 pitched_roof(-.35,0,3,4.5,3.6,.75,tile if name=='restaurant' else roof)
 box('Chimney',(1,.55,3.75),(.45,.5,1),brick);box('Chimney crown',(1,.55,4.26),(.56,.6,.12),white)
 box('Cafe sign',(-.35,-1.81,2.48),(4.35,.16,.4),forest);text('MAPLE KITCHEN' if name=='restaurant' else 'NEIGHBORHOOD CAFE',(-.35,-1.91,2.39),.22)
 for i in range(14):
  x=-2.6+i*.345;o=box('Canvas awning',(x,-2.14,2.07),(.34,.9,.08),awning if i%2==0 else white);o.rotation_euler.x=.18
  box('Scalloped valance',(x,-2.57,1.95),(.34,.05,.18),awning if i%2==0 else white)
 for x in [-2.5,1.85]:lamp(x,-1.8,1.6)
 # Side terrace, two round bistro tables, chairs and parasol.
 box('Timber terrace',(2.65,-.2,.12),(1.45,3.6,.18),wood)
 for y in [-1.25,.35]:
  cylinder('Bistro tabletop',(2.65,y,.9),.43,.08,white);cylinder('Table leg',(2.65,y,.5),.055,.8,forest)
  for dy in [-.57,.57]:
   box('Chair seat',(2.65,y+dy,.52),(.37,.35,.07),forest)
   box('Chair back',(2.65,y+dy+(.15 if dy>0 else -.15),.77),(.37,.05,.43),forest)
   for dx in [-.13,.13]:box('Chair leg',(2.65+dx,y+dy,.28),(.04,.24,.48),forest,.005)
 cylinder('Parasol mast',(2.65,1.2,1.25),.035,2.5,forest)
 bpy.ops.mesh.primitive_cone_add(vertices=24,radius1=.8,radius2=.08,depth=.32,location=(2.65,1.2,2.5));bpy.context.object.data.materials.append(white)
 planter(-2.2,-2.65);steps(-.4,-2.7,1.1);receipts.append(export(name))
clear()
box('Warehouse footing',(0,0,.14),(5.5,4.1,.28),concrete);box('Warehouse body',(.5,.15,1.55),(4.4,3.8,2.85),sage)
box('Front loading apron',(.6,-2.4,.18),(4.6,1,.36),concrete)
for x in [-.55,1.65]:
 box('Loading bay recess',(x,-1.79,1.18),(1.65,.08,1.85),roof)
 box('Roller door',(x,-1.85,1.25),(1.48,.06,1.65),white)
 for i in range(11):box('Shutter seam',(x,-1.89,.5+i*.14),(1.45,.025,.02),concrete,0)
 box('Loading bumper',(x,-2.01,.43),(1.65,.18,.12),rubber)
 for dx in [-.95,.95]:cylinder('Safety bollard',(x+dx,-2.65,.55),.06,.8,amber)
box('Office wing',(-2,0,1.85),(1.25,3.8,3.4),cream);window(-2,-1.93,1.55,.9,1.6)
box('Office roof',(-2,0,3.66),(1.5,4,.16),white)
box('Warehouse roof',(.5,.15,3.04),(4.65,4.1,.13),roof)
for i in range(14):box('Metal roof rib',(-1.7+i*.34,.15,3.12),(.04,4,.04),white,.008)
box('Food bank sign',(.4,-1.92,2.65),(3.65,.16,.43),forest);text('FOOD BANK',(.4,-2.02,2.55),.28)
for x in [-.7,.6]:
 o=box('Solar module',(x,.4,3.22),(1,1.7,.08),glass);o.rotation_euler.x=.14
hvac(-2,.9,3.93)
for y in [.6,1.35]:
 box('Pallet stack',(3,y,.22),(.7,.65,.12),wood)
 for z in [.47,.88]:box('Storage crate',(3,y,z),(.65,.6,.38),cream);box('Crate band',(3,y-.31,z),(.08,.025,.36),wood)
for x in [-1.5,2.6]:lamp(x,-1.9,2.5)
receipts.append(export('foodbank'))
clear()
box('Residential foundation',(0,0,.15),(4.1,3.7,.3),cream)
box('Residential block',(0,0,2.12),(3.7,3.35,3.95),brick)
for z in [.5,1.95,3.28]:
 box('Storey belt',(0,0,z),(3.85,3.48,.1),white)
 for x in [-1.12,1.12]:window(x,-1.7,z+.58,.77,1.02)
for x in [-1.87,1.87]:
 for y in [-.8,.65]:
  for z in [1.2,2.6,3.75]:box('Side sash',(x,y,z),(.05,.65,.8),white);box('Side glass',(x*1.012,y,z),(.025,.52,.67),glass)
window(0,-1.72,1.02,.8,1.65)
box('Porch canopy',(0,-2.05,2.05),(1.5,.95,.12),white)
for x in [-.63,.63]:box('Porch post',(x,-2.4,1.08),(.09,.09,1.9),white)
steps(0,-2.53,1.6);pitched_roof(0,0,4.15,3.9,3.6,1.1,roof)
box('Chimney',(-1.2,.6,4.75),(.43,.55,1.1),brick)
box('Welcome plaque',(0,-1.82,2.35),(1.5,.08,.32),forest);text('WELCOME HOME',(0,-1.88,2.28),.13)
for x in [-1.35,1.35]:planter(x,-2.1,.7);lamp(x,-1.8,2.25)
receipts.append(export('shelter'))
clear()
box('Kitchen podium',(0,0,.15),(5.3,4,.3),white)
box('Tall kitchen wing',(-.85,.25,1.9),(3.2,3.5,3.5),sage)
box('Low dining wing',(1.8,-.35,1.25),(2.1,3.2,2.2),cream)
for x in [-1.9,-.85,.2]:window(x,-1.53,1.5,.95,2.35)
for x in [1.2,2.2]:window(x,-1.98,1.23,.85,1.8)
for x in [-2.48,2.87]:
 for y in [-.9,0,.9]:box('Side glazing',(x,y,1.5),(.04,.77,1.7),glass)
for x in [-2.36,-1.36,-.36,.65]:box('Timber facade fin',(x,-1.65,1.7),(.075,.35,2.8),wood)
box('Floating entry canopy',(-.7,-2.08,2.9),(3.8,1.35,.12),white)
box('Kitchen signage',(-.85,-1.61,3.3),(2.8,.12,.38),forest);text('COMMUNITY KITCHEN',(-.85,-1.69,3.23),.16)
box('Roof terrace',(-.85,.25,3.7),(3.4,3.7,.16),white)
for x in [-2.45,.75]:box('Garden parapet',(x,.25,3.91),(.1,3.6,.3),white)
for y in [-1.5,2]:box('Garden parapet',(-.85,y,3.91),(3.3,.1,.3),white)
for x in [-1.8,-.8]:box('Roof planter',(x,1,3.98),(.7,1.1,.35),wood);box('Roof garden',(x,1,4.25),(.65,1,.3),leaf,.1)
for x in [-2.1,.2]:box('Pergola upright',(x,-.55,4.2),(.07,.07,1),wood)
for i in range(8):box('Pergola louver',(-2.1+i*.33,-.45,4.7),(.08,1.25,.07),wood)
box('Dining roof',(1.8,-.35,2.42),(2.2,3.3,.13),roof);hvac(1.8,.6,2.7)
steps(-.7,-2.63,1.5);planter(2.4,-2.4);receipts.append(export('kitchen'))
clear()
box('Cargo body',(0,.25,.73),(1.05,1.7,1.05),white,.1);box('Cab',(0,-.95,.61),(1.05,.7,.83),sage,.1)
box('Windscreen',(0,-1.31,.85),(.88,.03,.38),glass)
for x in [-.53,.53]:
 box('Cab window',(x,-.93,.86),(.025,.49,.32),glass)
 box('Rescue stripe',(x,.25,.67),(.025,1.5,.19),forest)
 box('Mirror',(x*1.18,-1.1,.82),(.13,.15,.12),forest)
 for y in [-.91,.79]:
  o=cylinder('Wheel',(x,y,.25),.23,.15,rubber);o.rotation_euler.y=math.pi/2
for x in [-.36,.36]:box('Headlight',(x,-1.33,.52),(.19,.03,.13),amber)
box('Rear doors',(0,1.12,.78),(.93,.025,.87),cream);box('Rear seam',(0,1.14,.78),(.02,.025,.87),roof)
receipts.append(export('van'))
(OUT/'manifest.json').write_text(json.dumps(receipts,indent=2))
print('Validated assets:',receipts)
