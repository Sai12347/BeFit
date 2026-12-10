import { useEffect, useState, useCallback, FormEvent } from 'react';
import { useAuth } from '@/lib/auth-context';
import { apiRequest } from '@/lib/api';
import { LoadingSpinner, EmptyState, ErrorState } from '@/components/ui';
import { Food, FOOD_CATEGORIES, DIETARY_PREFERENCES, MealType } from '@/types';
import { todayString } from '@/lib/utils';
import { Search, Plus, X, Apple, Trash2, Sparkles, Check, Clock, ChefHat, ExternalLink, Heart, ShoppingCart, UtensilsCrossed } from 'lucide-react';

interface SpoonacularFood {
  id?: string;
  spoonacular_id: number;
  name: string;
  image: string;
  summary?: string;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  serving_size: string;
  category: string;
  dietary_tags: string[];
  readyInMinutes: number | null;
  ingredients: string[];
  steps: string[];
  sourceUrl: string;
}

interface GroceryItem {
  id: string;
  name: string;
  checked: boolean;
}

const TAG_COLORS: Record<string, string> = {
  vegetarian: 'bg-green-50 text-green-600',
  vegan: 'bg-green-50 text-green-700',
  gluten_free: 'bg-blue-50 text-blue-600',
  keto: 'bg-purple-50 text-purple-600',
  paleo: 'bg-orange-50 text-orange-600',
};

export function FoodsPage() {
  const { profile } = useAuth();
  const [tab, setTab] = useState<'catalog' | 'spoonacular' | 'favorites' | 'grocery'>('catalog');
  const [foods, setFoods] = useState<Food[]>([]);
  const [favorites, setFavorites] = useState<SpoonacularFood[]>([]);
  const [groceryItems, setGroceryItems] = useState<GroceryItem[]>([]);
  const [newGrocery, setNewGrocery] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [showAddForm, setShowAddForm] = useState(false);

  // Spoonacular search state
  const [spQuery, setSpQuery] = useState('');
  const [spResults, setSpResults] = useState<SpoonacularFood[]>([]);
  const [spLoading, setSpLoading] = useState(false);
  const [spError, setSpError] = useState<string | null>(null);
  const [spSearched, setSpSearched] = useState(false);
  const [spSavedIds, setSpSavedIds] = useState<Record<number, boolean>>({});
  const [spSavingId, setSpSavingId] = useState<number | null>(null);
  const [spUseDiet, setSpUseDiet] = useState(false);
  const [selectedRecipe, setSelectedRecipe] = useState<SpoonacularFood | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  function showToast(msg: string) {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 2800);
  }

  const loadFavorites = useCallback(async () => {
    const { data } = await apiRequest<{ data: SpoonacularFood[] }>('/api/favorites');
    setFavorites(data?.data ?? []);
  }, []);

  const loadGrocery = useCallback(async () => {
    const { data } = await apiRequest<{ data: GroceryItem[] }>('/api/grocery');
    setGroceryItems(data?.data ?? []);
  }, []);

  const loadFoods = useCallback(async () => {
    setLoading(true);
    const { data, error } = await apiRequest<{ data: Food[] }>('/api/foods');

    if (error) {
      setError(error);
    } else {
      setFoods(data?.data ?? []);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    loadFoods();
    loadFavorites();
    loadGrocery();
  }, [loadFoods, loadFavorites, loadGrocery]);

  async function toggleFavorite(item: SpoonacularFood) {
    const existing = favorites.find(
      (f) => (item.spoonacular_id && f.spoonacular_id === item.spoonacular_id) || f.id === item.id
    );
    if (existing?.id) {
      await apiRequest(`/api/favorites/${existing.id}`, { method: 'DELETE' });
      showToast('Removed from Saved Recipes');
    } else {
      await apiRequest('/api/favorites', {
        method: 'POST',
        body: JSON.stringify(item),
      });
      showToast('Saved to Favorites!');
    }
    await loadFavorites();
  }

  async function addIngredientsToGrocery(ingredients: string[]) {
    if (!ingredients.length) return;
    const { error } = await apiRequest('/api/grocery', {
      method: 'POST',
      body: JSON.stringify({ items: ingredients }),
    });
    if (!error) {
      await loadGrocery();
      showToast(`Added ${ingredients.length} ingredients to Grocery List!`);
    }
  }

  async function quickLogRecipe(item: SpoonacularFood, mealType: MealType) {
    const { error } = await apiRequest('/api/meals/quick-log', {
      method: 'POST',
      body: JSON.stringify({
        date: todayString(),
        meal_type: mealType,
        food: {
          name: item.name,
          category: item.category || 'other',
          calories: item.calories,
          protein: item.protein,
          carbs: item.carbs,
          fat: item.fat,
          serving_size: item.serving_size || '1 serving',
          dietary_tags: item.dietary_tags || [],
        },
        quantity: 1,
      }),
    });
    if (!error) {
      await loadFoods();
      showToast(`Logged "${item.name}" to today's ${mealType}!`);
    }
  }

  async function addSingleGrocery(e: FormEvent) {
    e.preventDefault();
    if (!newGrocery.trim()) return;
    await apiRequest('/api/grocery', {
      method: 'POST',
      body: JSON.stringify({ name: newGrocery.trim() }),
    });
    setNewGrocery('');
    await loadGrocery();
  }

  async function toggleGroceryItem(item: GroceryItem) {
    await apiRequest(`/api/grocery/${item.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ checked: !item.checked }),
    });
    await loadGrocery();
  }

  async function deleteGroceryItem(id: string) {
    await apiRequest(`/api/grocery/${id}`, { method: 'DELETE' });
    await loadGrocery();
  }

  async function clearCheckedGrocery() {
    await apiRequest('/api/grocery?checked=true', { method: 'DELETE' });
    await loadGrocery();
  }

  const filteredFoods = foods.filter((f) => {
    const matchesSearch = f.name.toLowerCase().includes(search.toLowerCase());
    const matchesCategory = categoryFilter === 'all' || f.category === categoryFilter;
    return matchesSearch && matchesCategory;
  });

  async function deleteFood(foodId: string) {
    const { error } = await apiRequest(`/api/foods/${foodId}`, { method: 'DELETE' });
    if (error) {
      setError(error);
    } else {
      await loadFoods();
    }
  }

  async function handleSpoonacularSearch(e?: FormEvent) {
    if (e) e.preventDefault();
    const q = spQuery.trim();
    if (!q) return;

    setSpLoading(true);
    setSpError(null);
    setSpSearched(true);

    const dietParam =
      spUseDiet && profile?.dietary_preference && profile.dietary_preference !== 'none'
        ? `&diet=${encodeURIComponent(profile.dietary_preference)}`
        : '';

    const { data, error } = await apiRequest<{
      configured: boolean;
      data: SpoonacularFood[];
      message?: string;
    }>(`/api/spoonacular/foods?query=${encodeURIComponent(q)}${dietParam}`);

    setSpLoading(false);

    if (error) {
      setSpError(error);
      setSpResults([]);
    } else if (data && !data.configured) {
      setSpError(
        data.message ||
          'Spoonacular API is not configured yet. Add SPOONACULAR_API_KEY in .env and restart the server.'
      );
      setSpResults([]);
    } else {
      setSpResults(data?.data ?? []);
    }
  }

  async function saveSpoonacularFood(item: SpoonacularFood) {
    setSpSavingId(item.spoonacular_id);
    setSpError(null);

    const { error } = await apiRequest('/api/foods', {
      method: 'POST',
      body: JSON.stringify({
        name: item.name,
        category: item.category || 'other',
        calories: item.calories,
        protein: item.protein,
        carbs: item.carbs,
        fat: item.fat,
        serving_size: item.serving_size || '1 serving',
        dietary_tags: item.dietary_tags || [],
      }),
    });

    setSpSavingId(null);

    if (error) {
      setSpError(error);
    } else {
      setSpSavedIds((prev) => ({ ...prev, [item.spoonacular_id]: true }));
      await loadFoods();
    }
  }

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Header */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-2xl md:text-3xl font-display font-bold text-neutral-800">Food Catalog</h1>
          <p className="text-neutral-500 mt-1">Manage your foods or import live nutrition from Spoonacular</p>
        </div>
        <button onClick={() => setShowAddForm(true)} className="btn-primary flex items-center gap-2">
          <Plus className="w-4 h-4" /> Add Food
        </button>
      </div>

      {/* Mode tabs */}
      <div className="flex gap-1.5 bg-white p-1.5 rounded-2xl border border-neutral-200 overflow-x-auto">
        <button
          onClick={() => setTab('catalog')}
          className={`px-3.5 py-2 rounded-xl text-sm font-medium transition-colors flex items-center gap-1.5 whitespace-nowrap ${
            tab === 'catalog' ? 'bg-primary-600 text-white' : 'text-neutral-600 hover:bg-neutral-50'
          }`}
        >
          <Apple className="w-4 h-4" /> My Foods ({foods.length})
        </button>
        <button
          onClick={() => setTab('spoonacular')}
          className={`px-3.5 py-2 rounded-xl text-sm font-medium transition-colors flex items-center gap-1.5 whitespace-nowrap ${
            tab === 'spoonacular' ? 'bg-primary-600 text-white' : 'text-neutral-600 hover:bg-neutral-50'
          }`}
        >
          <Sparkles className="w-4 h-4" /> Search Spoonacular
        </button>
        <button
          onClick={() => setTab('favorites')}
          className={`px-3.5 py-2 rounded-xl text-sm font-medium transition-colors flex items-center gap-1.5 whitespace-nowrap ${
            tab === 'favorites' ? 'bg-primary-600 text-white' : 'text-neutral-600 hover:bg-neutral-50'
          }`}
        >
          <Heart className="w-4 h-4" /> Saved Recipes ({favorites.length})
        </button>
        <button
          onClick={() => setTab('grocery')}
          className={`px-3.5 py-2 rounded-xl text-sm font-medium transition-colors flex items-center gap-1.5 whitespace-nowrap ${
            tab === 'grocery' ? 'bg-primary-600 text-white' : 'text-neutral-600 hover:bg-neutral-50'
          }`}
        >
          <ShoppingCart className="w-4 h-4" /> Grocery ({groceryItems.filter((g) => !g.checked).length})
        </button>
      </div>

      {toastMsg && (
        <div className="bg-primary-600 text-white text-sm font-medium rounded-xl px-4 py-3 animate-slide-up flex items-center gap-2">
          <Check className="w-4 h-4" /> {toastMsg}
        </div>
      )}

      {tab === 'favorites' ? (
        favorites.length === 0 ? (
          <EmptyState
            icon={<Heart className="w-8 h-8" />}
            title="No saved recipes yet"
            description="Heart any recipe in Search Spoonacular to save it here for quick access."
            action={
              <button onClick={() => setTab('spoonacular')} className="btn-primary inline-flex items-center gap-2">
                <Sparkles className="w-4 h-4" /> Search Spoonacular
              </button>
            }
          />
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {favorites.map((item) => (
              <div key={item.id ?? item.spoonacular_id} className="card overflow-hidden flex flex-col">
                {item.image && (
                  <div className="h-40 bg-neutral-100 overflow-hidden relative">
                    <img src={item.image} alt={item.name} className="w-full h-full object-cover" />
                    <button
                      onClick={() => toggleFavorite(item)}
                      className="absolute top-3 right-3 w-9 h-9 rounded-full bg-white/90 text-rose-500 flex items-center justify-center shadow-sm hover:bg-white"
                      title="Remove from favorites"
                    >
                      <Heart className="w-4 h-4 fill-rose-500" />
                    </button>
                  </div>
                )}
                <div className="p-4 flex-1 flex flex-col justify-between gap-3">
                  <div>
                    <h3 className="font-semibold text-neutral-800">{item.name}</h3>
                    <p className="text-xs text-neutral-400 mt-0.5">
                      {item.calories} kcal · {item.protein}g P · {item.carbs}g C · {item.fat}g F
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <button
                      onClick={() => setSelectedRecipe(item)}
                      className="btn-secondary flex-1 py-2 px-3 text-sm flex items-center justify-center gap-1.5"
                    >
                      <ChefHat className="w-4 h-4" /> View Recipe
                    </button>
                    <button
                      onClick={() => quickLogRecipe(item, 'lunch')}
                      className="btn-primary flex-1 py-2 px-3 text-sm flex items-center justify-center gap-1.5"
                    >
                      <UtensilsCrossed className="w-4 h-4" /> Log Today
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )
      ) : tab === 'grocery' ? (
        <div className="space-y-4">
          <form onSubmit={addSingleGrocery} className="flex gap-2">
            <input
              type="text"
              value={newGrocery}
              onChange={(e) => setNewGrocery(e.target.value)}
              placeholder="Add an item to your grocery list..."
              className="input-field flex-1"
            />
            <button type="submit" disabled={!newGrocery.trim()} className="btn-primary px-5">
              Add
            </button>
          </form>

          {groceryItems.some((g) => g.checked) && (
            <div className="flex justify-end">
              <button
                onClick={clearCheckedGrocery}
                className="text-xs text-neutral-500 hover:text-red-600 font-medium transition-colors"
              >
                Clear checked items
              </button>
            </div>
          )}

          {groceryItems.length === 0 ? (
            <EmptyState
              icon={<ShoppingCart className="w-8 h-8" />}
              title="Your grocery list is empty"
              description="Add items above or open any Spoonacular recipe and click 'Add to Grocery List'."
            />
          ) : (
            <div className="card divide-y divide-neutral-100">
              {groceryItems.map((item) => (
                <div key={item.id} className="flex items-center gap-3 p-3.5 hover:bg-neutral-50 transition-colors">
                  <button
                    onClick={() => toggleGroceryItem(item)}
                    className={`w-5 h-5 rounded-md border flex items-center justify-center transition-colors flex-shrink-0 ${
                      item.checked
                        ? 'bg-primary-600 border-primary-600 text-white'
                        : 'border-neutral-300 bg-white'
                    }`}
                  >
                    {item.checked && <Check className="w-3.5 h-3.5" />}
                  </button>
                  <span className={`flex-1 text-sm ${item.checked ? 'line-through text-neutral-400' : 'text-neutral-700'}`}>
                    {item.name}
                  </span>
                  <button
                    onClick={() => deleteGroceryItem(item.id)}
                    className="w-7 h-7 rounded-lg text-neutral-300 hover:text-red-500 hover:bg-red-50 flex items-center justify-center transition-colors"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : tab === 'spoonacular' ? (
        <div className="space-y-5">
          <form onSubmit={handleSpoonacularSearch} className="flex flex-col sm:flex-row gap-2">
            <div className="relative flex-1">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-5 h-5 text-neutral-400" />
              <input
                type="text"
                value={spQuery}
                onChange={(e) => setSpQuery(e.target.value)}
                placeholder="Search Spoonacular (e.g. grilled chicken, oatmeal, paneer, smoothie)..."
                className="input-field pl-11"
              />
            </div>
            <button type="submit" disabled={spLoading || !spQuery.trim()} className="btn-primary px-6 whitespace-nowrap">
              {spLoading ? 'Searching...' : 'Search'}
            </button>
          </form>

          {profile?.dietary_preference && profile.dietary_preference !== 'none' && (
            <label className="inline-flex items-center gap-2 text-sm text-neutral-600 cursor-pointer">
              <input
                type="checkbox"
                checked={spUseDiet}
                onChange={(e) => setSpUseDiet(e.target.checked)}
                className="rounded border-neutral-300 text-primary-600 focus:ring-primary-500"
              />
              Filter by my dietary preference ({profile.dietary_preference.replace('_', ' ')})
            </label>
          )}

          {spError && <ErrorState message={spError} />}

          {spLoading ? (
            <div className="flex items-center justify-center py-16">
              <LoadingSpinner size="lg" />
            </div>
          ) : spResults.length > 0 ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {spResults.map((item) => {
                const isSaved = Boolean(spSavedIds[item.spoonacular_id]);
                const isSaving = spSavingId === item.spoonacular_id;
                return (
                  <div key={item.spoonacular_id} className="card overflow-hidden hover:shadow-md transition-shadow flex flex-col">
                    {item.image && (
                      <div className="h-40 bg-neutral-100 overflow-hidden relative">
                        <img src={item.image} alt={item.name} className="w-full h-full object-cover" />
                        <button
                          onClick={() => toggleFavorite(item)}
                          className="absolute top-3 right-3 w-9 h-9 rounded-full bg-white/90 hover:bg-white flex items-center justify-center shadow-sm transition-colors"
                          title="Save to Favorites"
                        >
                          <Heart
                            className={`w-4 h-4 ${
                              favorites.some((f) => f.spoonacular_id === item.spoonacular_id)
                                ? 'fill-rose-500 text-rose-500'
                                : 'text-neutral-500'
                            }`}
                          />
                        </button>
                      </div>
                    )}
                    <div className="p-4 flex-1 flex flex-col justify-between gap-3">
                      <div>
                        <h3 className="font-semibold text-neutral-800">{item.name}</h3>
                        <div className="flex items-center gap-2 text-xs text-neutral-400 mt-0.5">
                          <span>{item.serving_size}</span>
                          {item.readyInMinutes && (
                            <>
                              <span>·</span>
                              <span className="inline-flex items-center gap-1">
                                <Clock className="w-3 h-3" /> {item.readyInMinutes} min
                              </span>
                            </>
                          )}
                        </div>

                        <div className="flex items-center gap-2 mt-2">
                          <span className="text-sm font-bold text-neutral-800">{item.calories} kcal</span>
                        </div>

                        <div className="flex gap-2 mt-2 flex-wrap">
                          <span className="text-xs px-2 py-1 rounded-lg bg-blue-50 text-blue-600 font-medium">{item.protein}g protein</span>
                          <span className="text-xs px-2 py-1 rounded-lg bg-amber-50 text-amber-600 font-medium">{item.carbs}g carbs</span>
                          <span className="text-xs px-2 py-1 rounded-lg bg-rose-50 text-rose-500 font-medium">{item.fat}g fat</span>
                        </div>

                        {item.dietary_tags.length > 0 && (
                          <div className="flex gap-1.5 mt-2 flex-wrap">
                            {item.dietary_tags.map((tag) => (
                              <span key={tag} className={`text-xs px-2 py-0.5 rounded-full font-medium ${TAG_COLORS[tag] ?? 'bg-neutral-100 text-neutral-600'}`}>
                                {tag.replace('_', ' ')}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="flex gap-2">
                        <button
                          onClick={() => setSelectedRecipe(item)}
                          className="btn-secondary flex-1 py-2 px-3 text-sm flex items-center justify-center gap-1.5"
                        >
                          <ChefHat className="w-4 h-4" /> View Recipe
                        </button>
                        <button
                          onClick={() => saveSpoonacularFood(item)}
                          disabled={isSaved || isSaving}
                          className={`flex-1 py-2 px-3 rounded-xl text-sm font-medium flex items-center justify-center gap-1.5 transition-colors ${
                            isSaved
                              ? 'bg-primary-50 text-primary-700 border border-primary-200'
                              : 'btn-primary'
                          }`}
                        >
                          {isSaved ? (
                            <>
                              <Check className="w-4 h-4" /> Saved
                            </>
                          ) : isSaving ? (
                            'Saving...'
                          ) : (
                            <>
                              <Plus className="w-4 h-4" /> Save Food
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : spSearched && !spError ? (
            <EmptyState
              icon={<Search className="w-8 h-8" />}
              title="No Spoonacular results"
              description="Try a different food or dish keyword."
            />
          ) : (
            <EmptyState
              icon={<Sparkles className="w-8 h-8" />}
              title="Search live foods & recipes"
              description="Enter any food or meal above to fetch calories and macros from Spoonacular and save them to your catalog."
            />
          )}
        </div>
      ) : (
        <>
          {error && <ErrorState message={error} />}

          {/* Search */}
          <div className="relative">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-5 h-5 text-neutral-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search foods by name..."
              className="input-field pl-11"
            />
          </div>

          {/* Category filters */}
          <div className="flex gap-2 overflow-x-auto pb-2 -mx-4 px-4 md:mx-0 md:px-0">
            <button
              onClick={() => setCategoryFilter('all')}
              className={`px-4 py-2 rounded-xl text-sm font-medium whitespace-nowrap transition-colors ${
                categoryFilter === 'all' ? 'bg-primary-600 text-white' : 'bg-white text-neutral-600 hover:bg-neutral-50 border border-neutral-200'
              }`}
            >
              All
            </button>
            {FOOD_CATEGORIES.map((cat) => (
              <button
                key={cat.value}
                onClick={() => setCategoryFilter(cat.value)}
                className={`px-4 py-2 rounded-xl text-sm font-medium whitespace-nowrap transition-colors ${
                  categoryFilter === cat.value ? 'bg-primary-600 text-white' : 'bg-white text-neutral-600 hover:bg-neutral-50 border border-neutral-200'
                }`}
              >
                {cat.label}
              </button>
            ))}
          </div>

          {/* Foods list */}
          {loading ? (
            <div className="flex items-center justify-center py-20">
              <LoadingSpinner size="lg" />
            </div>
          ) : filteredFoods.length === 0 ? (
            <EmptyState
              icon={<Apple className="w-8 h-8" />}
              title="No foods found"
              description="Add a custom food or import one from the Search Spoonacular tab."
              action={
                <div className="flex gap-2 justify-center flex-wrap">
                  <button onClick={() => setTab('spoonacular')} className="btn-secondary inline-flex items-center gap-2">
                    <Sparkles className="w-4 h-4" /> Search Spoonacular
                  </button>
                  <button onClick={() => setShowAddForm(true)} className="btn-primary inline-flex items-center gap-2">
                    <Plus className="w-4 h-4" /> Add Custom Food
                  </button>
                </div>
              }
            />
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {filteredFoods.map((food) => (
                <div key={food.id} className="card p-4 hover:shadow-md transition-shadow">
                  <div className="flex items-start justify-between mb-2">
                    <div className="min-w-0 flex-1">
                      <h3 className="font-semibold text-neutral-800 truncate">{food.name}</h3>
                      <p className="text-xs text-neutral-400">{food.serving_size}</p>
                    </div>
                    <div className="flex items-center gap-2 ml-2">
                      {food.is_custom && (
                        <span className="text-xs px-2 py-0.5 rounded-full bg-accent-50 text-accent-600 font-medium">
                          Custom
                        </span>
                      )}
                      {food.is_custom && (
                        <button
                          onClick={() => deleteFood(food.id)}
                          className="w-7 h-7 rounded-lg text-neutral-300 hover:text-red-500 hover:bg-red-50 flex items-center justify-center transition-colors"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 mb-2">
                    <span className="text-sm font-bold text-neutral-800">{food.calories} kcal</span>
                    <span className="text-xs text-neutral-300">·</span>
                    <span className="text-xs text-neutral-400">{food.category}</span>
                  </div>

                  <div className="flex gap-2">
                    <span className="text-xs px-2 py-1 rounded-lg bg-blue-50 text-blue-600 font-medium">{food.protein}g protein</span>
                    <span className="text-xs px-2 py-1 rounded-lg bg-amber-50 text-amber-600 font-medium">{food.carbs}g carbs</span>
                    <span className="text-xs px-2 py-1 rounded-lg bg-rose-50 text-rose-500 font-medium">{food.fat}g fat</span>
                  </div>

                  {food.dietary_tags && food.dietary_tags.length > 0 && (
                    <div className="flex gap-1.5 mt-2 flex-wrap">
                      {food.dietary_tags.map((tag) => (
                        <span key={tag} className={`text-xs px-2 py-0.5 rounded-full font-medium ${TAG_COLORS[tag] ?? 'bg-neutral-100 text-neutral-600'}`}>
                          {tag.replace('_', ' ')}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {/* Add food form modal */}
      {showAddForm && (
        <AddFoodForm
          onClose={() => setShowAddForm(false)}
          onSaved={() => {
            setShowAddForm(false);
            loadFoods();
          }}
        />
      )}

      {/* Spoonacular recipe detail modal */}
      {selectedRecipe && (
        <SpoonacularRecipeModal
          recipe={selectedRecipe}
          isSaved={Boolean(spSavedIds[selectedRecipe.spoonacular_id])}
          isSaving={spSavingId === selectedRecipe.spoonacular_id}
          isFavorited={favorites.some(
            (f) =>
              (selectedRecipe.spoonacular_id && f.spoonacular_id === selectedRecipe.spoonacular_id) ||
              f.id === selectedRecipe.id
          )}
          onToggleFavorite={() => toggleFavorite(selectedRecipe)}
          onAddToGrocery={() => addIngredientsToGrocery(selectedRecipe.ingredients)}
          onQuickLog={(mealType) => quickLogRecipe(selectedRecipe, mealType)}
          onSave={() => saveSpoonacularFood(selectedRecipe)}
          onClose={() => setSelectedRecipe(null)}
        />
      )}
    </div>
  );
}

function SpoonacularRecipeModal({
  recipe,
  isSaved,
  isSaving,
  isFavorited,
  onToggleFavorite,
  onAddToGrocery,
  onQuickLog,
  onSave,
  onClose,
}: {
  recipe: SpoonacularFood;
  isSaved: boolean;
  isSaving: boolean;
  isFavorited: boolean;
  onToggleFavorite: () => void;
  onAddToGrocery: () => void;
  onQuickLog: (mealType: MealType) => void;
  onSave: () => void;
  onClose: () => void;
}) {
  const [logMealType, setLogMealType] = useState<MealType>('lunch');
  return (
    <div
      className="fixed inset-0 z-50 flex items-end md:items-center justify-center bg-neutral-900/40 animate-fade-in"
      onClick={onClose}
    >
      <div
        className="bg-white w-full md:max-w-xl md:rounded-2xl rounded-t-2xl max-h-[88vh] overflow-y-auto animate-slide-up"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sticky top-0 bg-white border-b border-neutral-100 p-4 flex items-center justify-between z-10">
          <div className="min-w-0 pr-3">
            <h3 className="font-display font-bold text-neutral-800 truncate">{recipe.name}</h3>
            <p className="text-xs text-neutral-400">
              {recipe.serving_size}
              {recipe.readyInMinutes ? ` · ${recipe.readyInMinutes} min` : ''}
            </p>
          </div>
          <button
            onClick={onClose}
            className="w-8 h-8 rounded-lg hover:bg-neutral-100 flex items-center justify-center transition-colors flex-shrink-0"
          >
            <X className="w-5 h-5 text-neutral-500" />
          </button>
        </div>

        {recipe.image && (
          <div className="h-52 bg-neutral-100 overflow-hidden">
            <img src={recipe.image} alt={recipe.name} className="w-full h-full object-cover" />
          </div>
        )}

        <div className="p-5 space-y-5">
          {/* Nutrition summary */}
          <div className="grid grid-cols-4 gap-2 text-center">
            <div className="bg-neutral-50 rounded-xl p-3">
              <div className="font-bold text-neutral-800 text-sm">{recipe.calories}</div>
              <div className="text-[10px] text-neutral-400">kcal</div>
            </div>
            <div className="bg-blue-50 rounded-xl p-3">
              <div className="font-bold text-blue-700 text-sm">{recipe.protein}g</div>
              <div className="text-[10px] text-blue-500">protein</div>
            </div>
            <div className="bg-amber-50 rounded-xl p-3">
              <div className="font-bold text-amber-700 text-sm">{recipe.carbs}g</div>
              <div className="text-[10px] text-amber-500">carbs</div>
            </div>
            <div className="bg-rose-50 rounded-xl p-3">
              <div className="font-bold text-rose-700 text-sm">{recipe.fat}g</div>
              <div className="text-[10px] text-rose-500">fat</div>
            </div>
          </div>

          {recipe.dietary_tags.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {recipe.dietary_tags.map((tag) => (
                <span
                  key={tag}
                  className={`text-xs px-2.5 py-0.5 rounded-full font-medium ${
                    TAG_COLORS[tag] ?? 'bg-neutral-100 text-neutral-600'
                  }`}
                >
                  {tag.replace('_', ' ')}
                </span>
              ))}
            </div>
          )}

          {/* Ingredients */}
          <div>
            <h4 className="font-display font-semibold text-neutral-800 mb-2 flex items-center gap-2">
              <ChefHat className="w-4 h-4 text-primary-600" /> Ingredients ({recipe.ingredients.length})
            </h4>
            {recipe.ingredients.length > 0 ? (
              <ul className="space-y-1.5">
                {recipe.ingredients.map((ing, i) => (
                  <li key={i} className="text-sm text-neutral-600 flex items-start gap-2 bg-neutral-50 rounded-lg px-3 py-2">
                    <span className="w-1.5 h-1.5 rounded-full bg-primary-500 mt-2 flex-shrink-0" />
                    <span>{ing}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-neutral-400">No ingredient list provided for this recipe.</p>
            )}
          </div>

          {/* Instructions */}
          <div>
            <h4 className="font-display font-semibold text-neutral-800 mb-2">Instructions</h4>
            {recipe.steps.length > 0 ? (
              <ol className="space-y-3">
                {recipe.steps.map((step, i) => (
                  <li key={i} className="flex gap-3">
                    <span className="flex-shrink-0 w-6 h-6 rounded-full bg-primary-600 text-white font-semibold flex items-center justify-center text-xs mt-0.5">
                      {i + 1}
                    </span>
                    <p className="text-sm text-neutral-600 leading-relaxed">{step}</p>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="text-sm text-neutral-400">
                No step-by-step instructions returned by Spoonacular for this item.
                {recipe.sourceUrl && ' You can view the full recipe at the source link below.'}
              </p>
            )}
          </div>

          {/* Quick log to today's meal */}
          <div className="bg-primary-50/70 border border-primary-100 rounded-xl p-3 flex items-center gap-2 flex-wrap">
            <span className="text-xs font-semibold text-primary-800 mr-auto">Quick-log to today:</span>
            <select
              value={logMealType}
              onChange={(e) => setLogMealType(e.target.value as MealType)}
              className="text-xs px-2.5 py-1.5 rounded-lg bg-white border border-primary-200 text-neutral-700"
            >
              <option value="breakfast">Breakfast</option>
              <option value="lunch">Lunch</option>
              <option value="dinner">Dinner</option>
              <option value="snack">Snack</option>
            </select>
            <button
              onClick={() => onQuickLog(logMealType)}
              className="px-3 py-1.5 rounded-lg bg-primary-600 hover:bg-primary-700 text-white text-xs font-semibold flex items-center gap-1"
            >
              <UtensilsCrossed className="w-3.5 h-3.5" /> Log Now
            </button>
          </div>

          {/* Actions */}
          <div className="flex gap-2 flex-wrap pt-2 border-t border-neutral-100">
            <button
              onClick={onToggleFavorite}
              className={`py-2.5 px-3 rounded-xl text-sm font-medium flex items-center justify-center gap-1.5 border transition-colors ${
                isFavorited
                  ? 'bg-rose-50 text-rose-600 border-rose-200'
                  : 'bg-white text-neutral-600 border-neutral-200 hover:bg-neutral-50'
              }`}
            >
              <Heart className={`w-4 h-4 ${isFavorited ? 'fill-rose-500' : ''}`} />
              {isFavorited ? 'Saved' : 'Favorite'}
            </button>
            {recipe.ingredients.length > 0 && (
              <button
                onClick={onAddToGrocery}
                className="btn-secondary py-2.5 px-3 text-sm flex items-center justify-center gap-1.5"
              >
                <ShoppingCart className="w-4 h-4" /> Grocery List
              </button>
            )}
            {recipe.sourceUrl && (
              <a
                href={recipe.sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-secondary py-2.5 px-3 flex items-center justify-center gap-1.5 text-sm"
              >
                <ExternalLink className="w-4 h-4" /> Source
              </a>
            )}
            <button
              onClick={onSave}
              disabled={isSaved || isSaving}
              className={`flex-1 py-2.5 px-4 rounded-xl text-sm font-medium flex items-center justify-center gap-1.5 transition-colors ${
                isSaved
                  ? 'bg-primary-50 text-primary-700 border border-primary-200'
                  : 'btn-primary'
              }`}
            >
              {isSaved ? (
                <>
                  <Check className="w-4 h-4" /> In My Foods
                </>
              ) : isSaving ? (
                'Saving...'
              ) : (
                <>
                  <Plus className="w-4 h-4" /> Save Food
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function AddFoodForm({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const { profile } = useAuth();
  const [name, setName] = useState('');
  const [category, setCategory] = useState('other');
  const [calories, setCalories] = useState('');
  const [protein, setProtein] = useState('');
  const [carbs, setCarbs] = useState('');
  const [fat, setFat] = useState('');
  const [servingSize, setServingSize] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const allTags = DIETARY_PREFERENCES.filter((p) => p.value !== 'none').map((p) => ({
    value: p.value,
    label: p.label,
  }));

  async function handleSave() {
    setError(null);
    if (!name.trim() || !calories) {
      setError('Name and calories are required.');
      return;
    }

    setSaving(true);
    const { error } = await apiRequest('/api/foods', {
      method: 'POST',
      body: JSON.stringify({
        name: name.trim(),
        category,
        calories: Number(calories) || 0,
        protein: Number(protein) || 0,
        carbs: Number(carbs) || 0,
        fat: Number(fat) || 0,
        serving_size: servingSize.trim() || '1 serving',
        dietary_tags: tags,
      }),
    });

    setSaving(false);

    if (error) {
      setError(error);
    } else {
      onSaved();
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end md:items-center justify-center bg-neutral-900/40 animate-fade-in" onClick={onClose}>
      <div
        className="bg-white w-full md:max-w-lg md:rounded-2xl rounded-t-2xl max-h-[85vh] overflow-y-auto animate-slide-up"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between p-4 border-b border-neutral-100 sticky top-0 bg-white z-10">
          <h3 className="font-display font-semibold text-neutral-800">Add Custom Food</h3>
          <button onClick={onClose} className="w-8 h-8 rounded-lg hover:bg-neutral-100 flex items-center justify-center transition-colors">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 space-y-4">
          <div>
            <label className="block text-sm font-medium text-neutral-700 mb-1.5">Name *</label>
            <input type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Protein Bar" className="input-field" />
          </div>

          <div>
            <label className="block text-sm font-medium text-neutral-700 mb-1.5">Category</label>
            <select value={category} onChange={(e) => setCategory(e.target.value)} className="input-field">
              {FOOD_CATEGORIES.map((cat) => (
                <option key={cat.value} value={cat.value}>{cat.label}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-sm font-medium text-neutral-700 mb-1.5">Serving Size</label>
            <input type="text" value={servingSize} onChange={(e) => setServingSize(e.target.value)} placeholder="e.g. 1 bar (40g)" className="input-field" />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-medium text-neutral-700 mb-1.5">Calories *</label>
              <input type="number" value={calories} onChange={(e) => setCalories(e.target.value)} placeholder="200" className="input-field" />
            </div>
            <div>
              <label className="block text-sm font-medium text-neutral-700 mb-1.5">Protein (g)</label>
              <input type="number" value={protein} onChange={(e) => setProtein(e.target.value)} placeholder="15" className="input-field" />
            </div>
            <div>
              <label className="block text-sm font-medium text-neutral-700 mb-1.5">Carbs (g)</label>
              <input type="number" value={carbs} onChange={(e) => setCarbs(e.target.value)} placeholder="25" className="input-field" />
            </div>
            <div>
              <label className="block text-sm font-medium text-neutral-700 mb-1.5">Fat (g)</label>
              <input type="number" value={fat} onChange={(e) => setFat(e.target.value)} placeholder="6" className="input-field" />
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-neutral-700 mb-2">Dietary Tags</label>
            <div className="flex gap-2 flex-wrap">
              {allTags.map((tag) => (
                <button
                  key={tag.value}
                  onClick={() => {
                    setTags((prev) =>
                      prev.includes(tag.value)
                        ? prev.filter((t) => t !== tag.value)
                        : [...prev, tag.value]
                    );
                  }}
                  className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                    tags.includes(tag.value)
                      ? 'bg-primary-600 text-white'
                      : 'bg-neutral-100 text-neutral-600 hover:bg-neutral-200'
                  }`}
                >
                  {tag.label}
                </button>
              ))}
            </div>
          </div>

          {error && (
            <div className="bg-red-50 text-red-600 text-sm rounded-xl px-4 py-3">{error}</div>
          )}

          <div className="flex gap-3 pt-2">
            <button onClick={onClose} className="btn-secondary flex-1">Cancel</button>
            <button onClick={handleSave} disabled={saving} className="btn-primary flex-1">
              {saving ? 'Saving...' : 'Save Food'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
