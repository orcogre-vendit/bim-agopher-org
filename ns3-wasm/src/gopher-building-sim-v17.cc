/*
 * Gopher-over-LoRa 101-building BIM-aware mesh simulator with TTL=3 role-constrained all-node mesh reachability mode.
 *
 * This is deliberately a calibration baseline, not a certified RF model. It
 * uses the real ns-3 LoRa PHY/interference/airtime implementation and imports
 * the user-edited BIM node placement from CSV. Building loss uses the BIM ray-cast wall/slab matrix supplied with this package.
 * V16 routing allows terminals to act as sources/destinations but only Edge Routers
 * may relay. V16 uses destination-oriented mesh routing: very local links may be direct; farther
 * terminal pairs must be delivered through one or two Edge Routers within TTL=3.
 */

#include "ns3/core-module.h"
#include "ns3/lorawan-module.h"
#include "ns3/mobility-module.h"
#include "ns3/propagation-module.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <deque>
#include <filesystem>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <limits>
#include <map>
#include <set>
#include <sstream>
#include <stdexcept>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

using namespace ns3;
using namespace ns3::lorawan;

NS_LOG_COMPONENT_DEFINE("GopherBuildingSim");

namespace
{

struct PlacementNode
{
    std::string address;
    std::string label;
    std::string role;
    std::string capabilities;
    std::string floorName;
    int floorNumber{0};
    Vector position;

    bool IsRelayCapable() const
    {
        // V16 role constraint: only Edge Routers forward packets.
        return role == "edge_router";
    }

    bool IsGateway() const
    {
        return role == "edge_router" || capabilities.find("gateway") != std::string::npos;
    }
};

std::vector<std::string>
ParseCsvLine(const std::string& input)
{
    std::vector<std::string> fields;
    std::string field;
    bool quoted = false;
    for (std::size_t i = 0; i < input.size(); ++i)
    {
        const char ch = input[i];
        if (ch == '"')
        {
            if (quoted && i + 1 < input.size() && input[i + 1] == '"')
            {
                field.push_back('"');
                ++i;
            }
            else
            {
                quoted = !quoted;
            }
        }
        else if (ch == ',' && !quoted)
        {
            fields.push_back(field);
            field.clear();
        }
        else
        {
            field.push_back(ch);
        }
    }
    fields.push_back(field);
    return fields;
}

std::vector<PlacementNode>
LoadPlacement(const std::string& path)
{
    std::ifstream input(path);
    if (!input)
    {
        throw std::runtime_error("cannot open placement CSV: " + path);
    }

    std::string line;
    if (!std::getline(input, line))
    {
        throw std::runtime_error("placement CSV is empty: " + path);
    }
    if (!line.empty() && line.back() == '\r')
    {
        line.pop_back();
    }
    if (line.size() >= 3 && static_cast<unsigned char>(line[0]) == 0xef &&
        static_cast<unsigned char>(line[1]) == 0xbb && static_cast<unsigned char>(line[2]) == 0xbf)
    {
        line.erase(0, 3);
    }
    const auto header = ParseCsvLine(line);
    std::unordered_map<std::string, std::size_t> column;
    for (std::size_t i = 0; i < header.size(); ++i)
    {
        column[header[i]] = i;
    }
    const std::vector<std::string> required = {
        "address", "label", "role", "capabilities", "floor", "floor_number", "x_m", "y_m", "z_m"};
    for (const auto& name : required)
    {
        if (!column.count(name))
        {
            throw std::runtime_error("placement CSV missing column: " + name);
        }
    }

    std::vector<PlacementNode> nodes;
    std::set<std::string> addresses;
    while (std::getline(input, line))
    {
        if (!line.empty() && line.back() == '\r')
        {
            line.pop_back();
        }
        if (line.empty())
        {
            continue;
        }
        const auto fields = ParseCsvLine(line);
        auto value = [&](const std::string& name) -> const std::string& {
            const auto index = column.at(name);
            if (index >= fields.size())
            {
                throw std::runtime_error("malformed placement CSV row");
            }
            return fields[index];
        };
        PlacementNode node;
        node.address = value("address");
        node.label = value("label");
        node.role = value("role");
        node.capabilities = value("capabilities");
        node.floorName = value("floor");
        node.floorNumber = std::stoi(value("floor_number"));
        node.position = Vector(std::stod(value("x_m")), std::stod(value("y_m")), std::stod(value("z_m")));
        if (!addresses.insert(node.address).second)
        {
            throw std::runtime_error("duplicate node address: " + node.address);
        }
        nodes.push_back(std::move(node));
    }
    if (nodes.empty())
    {
        throw std::runtime_error("placement CSV contains no nodes");
    }
    return nodes;
}


struct ObstacleInfo
{
    uint16_t wallCrossings{0};
    uint16_t slabCrossings{0};
    double distanceMeters{0.0};
    double wallPathMeters{0.0};
    double slabPathMeters{0.0};
    double wallMeanThicknessMeters{0.0};
    double slabMeanThicknessMeters{0.0};
    double wallMaterialLossDb{0.0};
    double slabMaterialLossDb{0.0};
    double materialLossDb{0.0};
    double concreteAttenuationDbPerM{0.0};
};

using ObstacleKey = std::pair<std::string, std::string>;
using ObstacleMap = std::map<ObstacleKey, ObstacleInfo>;

ObstacleKey
MakeObstacleKey(const std::string& a, const std::string& b)
{
    return a <= b ? ObstacleKey{a, b} : ObstacleKey{b, a};
}

ObstacleMap
LoadObstacleMap(const std::string& path)
{
    if (path.empty())
    {
        return {};
    }
    std::ifstream input(path);
    if (!input)
    {
        throw std::runtime_error("cannot open BIM obstacle CSV: " + path);
    }
    std::string line;
    if (!std::getline(input, line))
    {
        throw std::runtime_error("BIM obstacle CSV is empty: " + path);
    }
    if (!line.empty() && line.back() == '\r')
    {
        line.pop_back();
    }
    if (line.size() >= 3 && static_cast<unsigned char>(line[0]) == 0xef &&
        static_cast<unsigned char>(line[1]) == 0xbb && static_cast<unsigned char>(line[2]) == 0xbf)
    {
        line.erase(0, 3);
    }
    const auto header = ParseCsvLine(line);
    std::unordered_map<std::string, std::size_t> column;
    for (std::size_t i = 0; i < header.size(); ++i)
    {
        column[header[i]] = i;
    }
    const std::vector<std::string> required = {
        "from", "to", "wall_crossings", "slab_crossings", "distance_m",
        "wall_path_m", "slab_path_m", "wall_mean_thickness_m", "slab_mean_thickness_m",
        "wall_material_loss_db", "slab_material_loss_db", "material_loss_db",
        "concrete_attenuation_db_per_m"};
    for (const auto& name : required)
    {
        if (!column.count(name))
        {
            throw std::runtime_error("BIM obstacle CSV missing column: " + name);
        }
    }

    ObstacleMap result;
    while (std::getline(input, line))
    {
        if (!line.empty() && line.back() == '\r')
        {
            line.pop_back();
        }
        if (line.empty())
        {
            continue;
        }
        const auto fields = ParseCsvLine(line);
        auto value = [&](const std::string& name) -> const std::string& {
            const auto index = column.at(name);
            if (index >= fields.size())
            {
                throw std::runtime_error("malformed BIM obstacle CSV row");
            }
            return fields[index];
        };
        ObstacleInfo info;
        info.wallCrossings = static_cast<uint16_t>(std::stoul(value("wall_crossings")));
        info.slabCrossings = static_cast<uint16_t>(std::stoul(value("slab_crossings")));
        info.distanceMeters = std::stod(value("distance_m"));
        info.wallPathMeters = std::stod(value("wall_path_m"));
        info.slabPathMeters = std::stod(value("slab_path_m"));
        info.wallMeanThicknessMeters = std::stod(value("wall_mean_thickness_m"));
        info.slabMeanThicknessMeters = std::stod(value("slab_mean_thickness_m"));
        info.wallMaterialLossDb = std::stod(value("wall_material_loss_db"));
        info.slabMaterialLossDb = std::stod(value("slab_material_loss_db"));
        info.materialLossDb = std::stod(value("material_loss_db"));
        info.concreteAttenuationDbPerM = std::stod(value("concrete_attenuation_db_per_m"));
        result[MakeObstacleKey(value("from"), value("to"))] = info;
    }
    return result;
}

double
NormalCdf(double z)
{
    return 0.5 * (1.0 + std::erf(z / std::sqrt(2.0)));
}

std::string
JsonEscape(const std::string& text)
{
    std::ostringstream out;
    for (const unsigned char ch : text)
    {
        switch (ch)
        {
        case '\\':
            out << "\\\\";
            break;
        case '"':
            out << "\\\"";
            break;
        case '\n':
            out << "\\n";
            break;
        case '\r':
            out << "\\r";
            break;
        case '\t':
            out << "\\t";
            break;
        default:
            if (ch < 0x20)
            {
                out << "\\u" << std::hex << std::setw(4) << std::setfill('0') << unsigned(ch)
                    << std::dec;
            }
            else
            {
                out << ch;
            }
        }
    }
    return out.str();
}

class GopherTag : public Tag
{
  public:
    static TypeId GetTypeId()
    {
        static TypeId tid = TypeId("ns3::GopherTag").SetParent<Tag>().AddConstructor<GopherTag>();
        return tid;
    }

    TypeId GetInstanceTypeId() const override
    {
        return GetTypeId();
    }

    uint32_t GetSerializedSize() const override
    {
        return 12;
    }

    void Serialize(TagBuffer buffer) const override
    {
        buffer.WriteU32(packetId);
        buffer.WriteU16(origin);
        buffer.WriteU16(previousHop);
        buffer.WriteU16(target);
        buffer.WriteU8(ttl);
        buffer.WriteU8(hops);
    }

    void Deserialize(TagBuffer buffer) override
    {
        packetId = buffer.ReadU32();
        origin = buffer.ReadU16();
        previousHop = buffer.ReadU16();
        target = buffer.ReadU16();
        ttl = buffer.ReadU8();
        hops = buffer.ReadU8();
    }

    void Print(std::ostream& os) const override
    {
        os << "origin=" << origin << ",pkt=" << packetId << ",ttl=" << unsigned(ttl)
           << ",hops=" << unsigned(hops) << ",prev=" << previousHop << ",target=" << target;
    }

    uint32_t packetId{0};
    uint16_t origin{0};
    uint16_t previousHop{0};
    uint16_t target{0};
    uint8_t ttl{3};
    uint8_t hops{0};
};

NS_OBJECT_ENSURE_REGISTERED(GopherTag);


class BimObstacleLossModel : public PropagationLossModel
{
  public:
    static TypeId GetTypeId()
    {
        static TypeId tid = TypeId("ns3::BimObstacleLossModel")
                                .SetParent<PropagationLossModel>()
                                .AddConstructor<BimObstacleLossModel>();
        return tid;
    }

    BimObstacleLossModel()
    {
        m_shadow = CreateObject<NormalRandomVariable>();
    }

    void SetParameters(double exponent,
                       double referenceLossDb,
                       double wallLossDb,
                       double slabLossDb,
                       double shadowSigmaDb)
    {
        m_exponent = exponent;
        m_referenceLossDb = referenceLossDb;
        // wallLossDb/slabLossDb are retained as legacy CLI parameters only.
        // V16 uses the per-link ITU-R P.2040 thickness-based material loss
        // precomputed in the BIM obstacle matrix.
        m_wallLossDb = wallLossDb;
        m_slabLossDb = slabLossDb;
        m_shadowSigmaDb = shadowSigmaDb;
        m_shadow->SetAttribute("Mean", DoubleValue(0.0));
        m_shadow->SetAttribute("Variance", DoubleValue(shadowSigmaDb * shadowSigmaDb));
    }

    void SetObstacles(ObstacleMap obstacles)
    {
        m_obstacles = std::move(obstacles);
    }

    void RegisterNode(Ptr<MobilityModel> mobility, const std::string& address)
    {
        m_addresses[PeekPointer(mobility)] = address;
    }

    ObstacleInfo GetObstacleInfo(Ptr<MobilityModel> a, Ptr<MobilityModel> b) const
    {
        const auto ia = m_addresses.find(PeekPointer(a));
        const auto ib = m_addresses.find(PeekPointer(b));
        if (ia == m_addresses.end() || ib == m_addresses.end())
        {
            return {};
        }
        const ObstacleMap& obstacles = m_sharedObstacles ? *m_sharedObstacles : m_obstacles;
        const auto found = obstacles.find(MakeObstacleKey(ia->second, ib->second));
        if (found == obstacles.end())
        {
            return {};
        }
        return found->second;
    }

    // V17: use an obstacle map owned by the caller (shared across self-heal attempts).
    void SetSharedObstacles(const ObstacleMap* obstacles)
    {
        m_sharedObstacles = obstacles;
    }

    double CalcMeanRxPower(double txPowerDbm,
                           Ptr<MobilityModel> a,
                           Ptr<MobilityModel> b) const
    {
        const double distance = std::max(1.0, a->GetDistanceFrom(b));
        const ObstacleInfo obstacle = GetObstacleInfo(a, b);
        const double loss = m_referenceLossDb +
                            10.0 * m_exponent * std::log10(distance) +
                            obstacle.materialLossDb;
        return txPowerDbm - loss;
    }

  private:
    double DoCalcRxPower(double txPowerDbm,
                         Ptr<MobilityModel> a,
                         Ptr<MobilityModel> b) const override
    {
        double rx = CalcMeanRxPower(txPowerDbm, a, b);
        if (m_shadowSigmaDb > 0.0)
        {
            rx += m_shadow->GetValue();
        }
        return rx;
    }

    int64_t DoAssignStreams(int64_t stream) override
    {
        m_shadow->SetStream(stream);
        return 1;
    }

    double m_exponent{2.35};
    double m_referenceLossDb{31.7};
    double m_wallLossDb{10.0};
    double m_slabLossDb{10.0};
    double m_shadowSigmaDb{8.0};
    ObstacleMap m_obstacles;
    const ObstacleMap* m_sharedObstacles{nullptr};
    std::unordered_map<const MobilityModel*, std::string> m_addresses;
    Ptr<NormalRandomVariable> m_shadow;
};

NS_OBJECT_ENSURE_REGISTERED(BimObstacleLossModel);

// V17 self-heal test: seeded generator for the trial choices (source, target, failure time,
// failed node). Same algorithm as createRng() in v17/selfheal-core.js (splitmix32 -> sfc32),
// so the first pair drawn for a seed is the same in both implementations.
struct SfcRng
{
    explicit SfcRng(int64_t seed)
    {
        uint32_t s = static_cast<uint32_t>(static_cast<uint64_t>(seed));
        auto split = [&s]() {
            s += 0x9e3779b9u;
            uint32_t z = s;
            z = (z ^ (z >> 16)) * 0x85ebca6bu;
            z = (z ^ (z >> 13)) * 0xc2b2ae35u;
            return z ^ (z >> 16);
        };
        a = split();
        b = split();
        c = split();
        d = split();
        for (int i = 0; i < 12; ++i)
        {
            Next();
        }
    }

    double Next()
    {
        const uint32_t t = a + b + d;
        d += 1;
        a = b ^ (b >> 9);
        b = c + (c << 3);
        c = (c << 21) | (c >> 11);
        c += t;
        return t / 4294967296.0;
    }

    uint32_t Int(uint32_t n)
    {
        return std::min<uint32_t>(n - 1, static_cast<uint32_t>(std::floor(Next() * n)));
    }

    uint32_t a{0};
    uint32_t b{0};
    uint32_t c{0};
    uint32_t d{0};
};

struct SelfHealOutcome
{
    bool ok{false};
    std::string reason;
    double failureAt{0.0};
    double deadline{0.0};
    uint32_t failed{std::numeric_limits<uint32_t>::max()};
    uint64_t transmissions{0};
    uint64_t ackTimeouts{0};
    uint64_t notices{0};
    uint64_t phyTransmissions{0};
    uint64_t cadBusyRetries{0};
    uint64_t belowSensitivity{0};
    std::vector<uint32_t> prePath;
    std::vector<uint32_t> postPath;
    bool recovered{false};
    double recoveredAt{0.0};
    double recoveryS{0.0};
    double recoveryOriginAt{0.0};
};

class MeshExperiment;

class MeshAgent
{
  public:
    MeshAgent(MeshExperiment* experiment, uint32_t index)
        : m_experiment(experiment),
          m_index(index)
    {
    }

    void Receive(Ptr<const Packet> packet);

  private:
    MeshExperiment* m_experiment;
    uint32_t m_index;
};

class MeshExperiment
{
  public:
    struct HopTrace
    {
        uint32_t from{0};
        uint32_t to{0};
        double receivedAtSeconds{0.0};
        double rssiDbm{0.0};
        uint8_t ttl{0};
        uint8_t hops{0};
        double distanceMeters{0.0};
        uint16_t wallCrossings{0};
        uint16_t slabCrossings{0};
        double wallPathMeters{0.0};
        double slabPathMeters{0.0};
        double wallMaterialLossDb{0.0};
        double slabMaterialLossDb{0.0};
        double materialLossDb{0.0};
    };

    struct PacketRoute
    {
        uint32_t packetId{0};
        double deliveredAtSeconds{0.0};
        double latencySeconds{0.0};
        std::string gateway;
        std::vector<HopTrace> hops;
    };

    struct ReachabilityStats
    {
        uint32_t receivedPackets{0};
        double latencySumSeconds{0.0};
        double lastHopRssiSumDbm{0.0};
        uint32_t lastHopRssiSamples{0};
        uint8_t minHops{255};
        bool hasRepresentative{false};
        double representativeWeakestRssiDbm{-std::numeric_limits<double>::infinity()};
        PacketRoute representative;
    };

    struct PlannedRoute
    {
        std::vector<uint32_t> nodes;
        std::string policy;
    };

    struct Options
    {
        std::string placement;
        std::string output;
        std::string mode{"coverage"};
        std::string source;
        std::string sink{"P10"};
        std::string failedRouter;
        std::string obstacles;
        uint32_t packets{100};
        uint32_t payloadBytes{60};
        uint32_t seed{260824};
        uint32_t run{1};
        uint8_t ttl{3};
        bool terminalRelays{false};
        uint8_t spreadingFactor{9};
        double txPowerDbm{14.0};
        double intervalSeconds{2.0};
        double failureAtSeconds{20.1};
        double pathLossExponent{2.35};
        double wallLossDb{10.0};
        double slabLossDb{10.0};
        double shadowSigmaDb{8.0};
        double receiverSensitivityDbm{-129.0};
        double directMaxDistanceM{15.0};
        double directMinMeanRssiDbm{-80.0};
        int directMaxFloorGap{0};
        uint16_t directMaxWalls{1};
        uint16_t directMaxSlabs{0};
        double twoHopMaxSourceToDestEdgeM{45.0};
        double twoHopMinSourceToDestEdgeRssiDbm{-95.0};
        double farDistanceM{45.0};
        int farFloorGap{2};
        double accessEdgeMinMeanRssiDbm{-110.0};
        // V17 self-heal test (--mode=selfheal)
        int64_t startSeed{1};
        uint32_t repeats{30};
        uint32_t warmupPackets{3};
        double recoveryLimitS{6.0};
        uint32_t sameHopRetries{0};
        uint32_t maxFailoverPerHop{2};
        uint32_t ackPayloadBytes{0};
        double ackGuardSymbols{12.25};
        double failoverMinMarginSigma{2.0};
        uint32_t maxPairDraws{200};
        bool requireBypassPath{true};
        bool trace{false};
        bool skipHopelessLinks{false};
    };

    explicit MeshExperiment(Options options)
        : m_options(std::move(options))
    {
        m_txParams.spreadingFactor = m_options.spreadingFactor;
        m_txParams.bandwidthHz = 125000;
        m_txParams.codingRate = CodingRate::CR_4_6;
        m_txParams.lowDataRateOptimize = false;
        m_txParams.preambleLenSymb = 8;
        m_txParams.implicitHeader = false;
        m_txParams.crcEnabled = false;
    }

    void Run()
    {
        m_placement = LoadPlacement(m_options.placement);
        if (m_placement.size() > std::numeric_limits<uint16_t>::max())
        {
            throw std::runtime_error("too many nodes for GopherTag index");
        }
        for (uint32_t i = 0; i < m_placement.size(); ++i)
        {
            m_indexByAddress[m_placement[i].address] = i;
        }

        m_obstacles = LoadObstacleMap(m_options.obstacles);
        RngSeedManager::SetSeed(m_options.seed);
        RngSeedManager::SetRun(m_options.run);
        SetupChannelAndNodes();
        SelectEndpoints();
        BuildV16RoutePlans();
        m_reachability.resize(m_placement.size());

        const uint32_t phyBytes = m_options.payloadBytes + 16;
        const double toaSeconds = LoraPhy::GetTimeOnAir(phyBytes, m_txParams).GetSeconds();
        m_intervalSeconds = std::max(m_options.intervalSeconds, 3.0 * toaSeconds * 1.3);
        m_startTimeSeconds = 1.0;

        uint32_t scheduledOriginPackets = 0;
        if (m_options.mode == "planned_reachability")
        {
            for (uint32_t target = 0; target < m_placement.size(); ++target)
            {
                if (target == m_sourceIndex || m_plannedRoutes[target].nodes.empty()) continue;
                for (uint32_t repeat = 0; repeat < m_options.packets; ++repeat)
                {
                    const uint32_t packetId = target * m_options.packets + repeat;
                    Simulator::Schedule(Seconds(m_startTimeSeconds + scheduledOriginPackets * m_intervalSeconds),
                                        &MeshExperiment::SendPlannedOrigin,
                                        this,
                                        packetId,
                                        target);
                    ++scheduledOriginPackets;
                }
            }
        }
        else
        {
            for (uint32_t packetId = 0; packetId < m_options.packets; ++packetId)
            {
                Simulator::Schedule(Seconds(m_startTimeSeconds + packetId * m_intervalSeconds),
                                    &MeshExperiment::SendOrigin,
                                    this,
                                    packetId);
                ++scheduledOriginPackets;
            }
        }
        if (!m_options.failedRouter.empty())
        {
            const auto it = m_indexByAddress.find(m_options.failedRouter);
            if (it == m_indexByAddress.end())
            {
                throw std::runtime_error("failed router not found: " + m_options.failedRouter);
            }
            if (!m_placement[it->second].IsRelayCapable())
            {
                throw std::runtime_error("failure target is not relay-capable: " + m_options.failedRouter);
            }
            m_failureIndex = it->second;
            Simulator::Schedule(Seconds(m_options.failureAtSeconds),
                                &MeshExperiment::DisableRouter,
                                this,
                                it->second);
        }

        const double stopAt = m_startTimeSeconds + scheduledOriginPackets * m_intervalSeconds + 5.0;
        Simulator::Stop(Seconds(stopAt));
        Simulator::Run();
        WriteResult(toaSeconds);
        Simulator::Destroy();
    }

    void OnReceive(uint32_t receiver, Ptr<const Packet> original)
    {
        if (!m_enabled[receiver])
        {
            return;
        }
        if (m_selfHeal)
        {
            ShOnReceive(receiver, original);
            return;
        }
        Ptr<Packet> packet = original->Copy();
        GopherTag tag;
        if (!packet->RemovePacketTag(tag))
        {
            ++m_malformedDrops;
            return;
        }
        const uint64_t baseKey = (uint64_t(tag.origin) << 32) | tag.packetId;
        const bool routedReachabilityMode = m_options.mode == "routed_reachability";
        const bool plannedReachabilityMode = m_options.mode == "planned_reachability";
        const bool receiverRelayCapable = m_placement[receiver].IsRelayCapable();
        if (receiver == m_sourceIndex)
        {
            return;
        }
        // In V16 planned mode, only the designated next hop participates in the
        // route. Other nodes may hear the LoRa PHY transmission, but they are not
        // routing participants and are discarded before trace storage. This keeps
        // the experiment destination-specific and memory-bounded.
        if (plannedReachabilityMode)
        {
            if (tag.target >= m_plannedRoutes.size())
            {
                return;
            }
            const auto& planned = m_plannedRoutes[tag.target];
            const std::size_t expectedIndex = static_cast<std::size_t>(tag.hops) + 1;
            if (planned.nodes.empty() || expectedIndex >= planned.nodes.size() ||
                receiver != planned.nodes[expectedIndex] ||
                tag.previousHop != planned.nodes[expectedIndex - 1])
            {
                ++m_policyRejectedReceptions;
                return;
            }
        }
        // V16 permits an Edge Router to forward the same controlled-flood packet once
        // at each hop depth. This keeps TTL=3 bounded while allowing an Edge Router
        // that heard the source directly to later forward a Source->Edge->Edge copy.
        // Terminals still use one base duplicate key because they never relay.
        const uint64_t key = routedReachabilityMode && receiverRelayCapable
                                 ? (baseKey ^ (uint64_t(tag.hops & 0x0f) << 52))
                                 : baseKey;

        if (Seen(receiver, key))
        {
            auto pending = m_pendingForwards[receiver].find(key);
            if (pending != m_pendingForwards[receiver].end())
            {
                pending->second.Cancel();
                m_pendingForwards[receiver].erase(pending);
                ++m_relayForwardsSuppressed;
            }
            ++m_duplicateDrops;
            return;
        }

        LoraTag radioTag;
        double rssi = std::numeric_limits<double>::quiet_NaN();
        if (packet->PeekPacketTag(radioTag))
        {
            rssi = radioTag.GetReceivePower();
        }
        Ptr<MobilityModel> previousMobility = m_nodes.Get(tag.previousHop)->GetObject<MobilityModel>();
        Ptr<MobilityModel> receiverMobility = m_nodes.Get(receiver)->GetObject<MobilityModel>();
        const ObstacleInfo obstacle = m_loss->GetObstacleInfo(previousMobility, receiverMobility);
        m_receptionTrace[tag.packetId][receiver] = {
            tag.previousHop,
            receiver,
            Simulator::Now().GetSeconds(),
            rssi,
            tag.ttl,
            tag.hops,
            CalculateDistance(m_placement[tag.previousHop].position, m_placement[receiver].position),
            obstacle.wallCrossings,
            obstacle.slabCrossings,
            obstacle.wallPathMeters,
            obstacle.slabPathMeters,
            obstacle.wallMaterialLossDb,
            obstacle.slabMaterialLossDb,
            obstacle.materialLossDb};

        const bool gateway = m_placement[receiver].IsGateway();
        const bool reachabilityMode = m_options.mode == "reachability" || routedReachabilityMode || m_options.mode == "planned_reachability";
        const bool deliveredHere = m_options.mode == "coverage" ? gateway : receiver == m_sinkIndex;
        if (gateway)
        {
            auto& stats = m_gatewayStats[m_placement[receiver].address];
            ++stats.first;
            if (std::isfinite(rssi))
            {
                stats.second += rssi;
            }
        }

        if (plannedReachabilityMode)
        {
            Remember(receiver, baseKey);
            if (receiver == tag.target)
            {
                RecordReachability(tag, receiver, rssi);
                return;
            }
            if (!receiverRelayCapable || tag.ttl <= 1)
            {
                ++m_policyRejectedReceptions;
                return;
            }
            --tag.ttl;
            ++tag.hops;
            tag.previousHop = static_cast<uint16_t>(receiver);
            packet->AddPacketTag(tag);
            ++m_relayForwardsScheduled;
            const Time backoff = MilliSeconds(45 + (receiver * 37 + tag.packetId * 17) % 160);
            Simulator::Schedule(backoff, &MeshExperiment::RequestTransmit, this, receiver, packet);
            return;
        }

        if (routedReachabilityMode)
        {
            PacketRoute candidate = BuildRouteTo(tag, receiver);
            const bool accepted = RouteMeetsV16Policy(candidate, receiver);
            if (accepted)
            {
                Remember(receiver, key);
                RecordReachability(tag, receiver, rssi);
            }
            else if (!receiverRelayCapable)
            {
                // Terminal is not a relay and this reception does not satisfy the
                // V16 destination-oriented routing rule. Keep it unremembered so a later
                // Edge-Router-mediated copy of the same packet can still be accepted.
                ++m_policyRejectedReceptions;
                return;
            }
            else
            {
                // Edge Routers are forwarding infrastructure and are remembered on
                // first reception even if this particular route is not a target route.
                Remember(receiver, key);
            }
        }
        else
        {
            Remember(receiver, key);
            if (reachabilityMode)
            {
                RecordReachability(tag, receiver, rssi);
            }
            else if (deliveredHere)
            {
                Deliver(tag, receiver, rssi);
                return;
            }
        }

        // V16 policy: terminals never relay. Only Edge Routers / explicit relays forward.
        if (receiverRelayCapable && tag.ttl > 1)
        {
            --tag.ttl;
            ++tag.hops;
            tag.previousHop = static_cast<uint16_t>(receiver);
            packet->AddPacketTag(tag);
            ++m_relayForwardsScheduled;
            const Time backoff = MilliSeconds(45 + (receiver * 37 + tag.packetId * 17) % 160);
            m_pendingForwards[receiver][key] =
                Simulator::Schedule(backoff,
                                    &MeshExperiment::RequestPendingTransmit,
                                    this,
                                    receiver,
                                    key,
                                    packet);
        }
    }

  private:
    double MeanRssi(uint32_t from, uint32_t to) const
    {
        Ptr<MobilityModel> a = m_nodes.Get(from)->GetObject<MobilityModel>();
        Ptr<MobilityModel> b = m_nodes.Get(to)->GetObject<MobilityModel>();
        return m_loss->CalcMeanRxPower(m_options.txPowerDbm, a, b);
    }

    ObstacleInfo ObstacleBetween(uint32_t from, uint32_t to) const
    {
        Ptr<MobilityModel> a = m_nodes.Get(from)->GetObject<MobilityModel>();
        Ptr<MobilityModel> b = m_nodes.Get(to)->GetObject<MobilityModel>();
        return m_loss->GetObstacleInfo(a, b);
    }

    bool IsLocalDirectAllowed(uint32_t source, uint32_t receiver) const
    {
        const double distance = CalculateDistance(m_placement[source].position, m_placement[receiver].position);
        const int floorGap = std::abs(m_placement[source].floorNumber - m_placement[receiver].floorNumber);
        const double meanRssi = MeanRssi(source, receiver);
        const ObstacleInfo obstacle = ObstacleBetween(source, receiver);
        return distance <= m_options.directMaxDistanceM &&
               meanRssi >= m_options.directMinMeanRssiDbm &&
               floorGap <= m_options.directMaxFloorGap &&
               obstacle.wallCrossings <= m_options.directMaxWalls &&
               obstacle.slabCrossings <= m_options.directMaxSlabs;
    }

    double EdgeAccessScore(uint32_t node, uint32_t edge) const
    {
        const double distance = CalculateDistance(m_placement[node].position, m_placement[edge].position);
        const int floorGap = std::abs(m_placement[node].floorNumber - m_placement[edge].floorNumber);
        const ObstacleInfo obstacle = ObstacleBetween(node, edge);
        const double meanRssi = MeanRssi(node, edge);
        const double weakPenalty = std::max(0.0, -100.0 - meanRssi) * 4.0;
        // Destination/source proximity is the dominant term. Floors and concrete
        // crossings are then penalized so the selected access Edge Router is both
        // geometrically nearby and RF-plausible.
        return distance + 18.0 * floorGap + 4.0 * obstacle.wallCrossings +
               8.0 * obstacle.slabCrossings + weakPenalty;
    }

    std::vector<uint32_t> RankedAccessEdges(uint32_t node) const
    {
        std::vector<std::pair<double, uint32_t>> scored;
        for (uint32_t i = 0; i < m_placement.size(); ++i)
        {
            if (!m_placement[i].IsRelayCapable() || i == node)
            {
                continue;
            }
            const double rssi = MeanRssi(node, i);
            if (rssi < m_options.accessEdgeMinMeanRssiDbm)
            {
                continue;
            }
            scored.emplace_back(EdgeAccessScore(node, i), i);
        }
        if (scored.empty())
        {
            for (uint32_t i = 0; i < m_placement.size(); ++i)
            {
                if (m_placement[i].IsRelayCapable() && i != node)
                {
                    scored.emplace_back(EdgeAccessScore(node, i), i);
                }
            }
        }
        std::sort(scored.begin(), scored.end(), [](const auto& a, const auto& b) {
            if (std::abs(a.first - b.first) > 1e-9) return a.first < b.first;
            return a.second < b.second;
        });
        std::vector<uint32_t> out;
        for (const auto& item : scored) out.push_back(item.second);
        return out;
    }

    uint32_t ChooseBridgeEdge(uint32_t fromEdge, uint32_t toEdge) const
    {
        uint32_t best = kNoIndex;
        double bestScore = std::numeric_limits<double>::infinity();
        for (uint32_t i = 0; i < m_placement.size(); ++i)
        {
            if (!m_placement[i].IsRelayCapable() || i == fromEdge || i == toEdge)
            {
                continue;
            }
            const double r1 = MeanRssi(fromEdge, i);
            const double r2 = MeanRssi(i, toEdge);
            const double d1 = CalculateDistance(m_placement[fromEdge].position, m_placement[i].position);
            const double d2 = CalculateDistance(m_placement[i].position, m_placement[toEdge].position);
            const double bottleneck = std::min(r1, r2);
            const double score = d1 + d2 + std::max(0.0, -95.0 - bottleneck) * 6.0;
            if (score < bestScore)
            {
                bestScore = score;
                best = i;
            }
        }
        return best;
    }

    PlannedRoute PlanRouteTo(uint32_t target) const
    {
        PlannedRoute plan;
        if (target == m_sourceIndex) return plan;
        if (IsLocalDirectAllowed(m_sourceIndex, target))
        {
            plan.nodes = {m_sourceIndex, target};
            plan.policy = "local-direct";
            return plan;
        }

        const bool sourceEdgeRole = m_placement[m_sourceIndex].IsRelayCapable();
        const bool targetEdgeRole = m_placement[target].IsRelayCapable();
        const double endpointDistance = CalculateDistance(m_placement[m_sourceIndex].position, m_placement[target].position);
        const int floorGap = std::abs(m_placement[m_sourceIndex].floorNumber - m_placement[target].floorNumber);
        const auto sourceEdges = RankedAccessEdges(m_sourceIndex);
        const auto targetEdges = RankedAccessEdges(target);

        if (!sourceEdgeRole && !targetEdgeRole)
        {
            if (targetEdges.empty() || sourceEdges.empty()) return plan;
            uint32_t destEdge = targetEdges.front();
            const double sourceToDestEdgeDistance = CalculateDistance(m_placement[m_sourceIndex].position, m_placement[destEdge].position);
            const double sourceToDestEdgeRssi = MeanRssi(m_sourceIndex, destEdge);
            const bool forceThree = endpointDistance > m_options.farDistanceM ||
                                    floorGap >= m_options.farFloorGap ||
                                    sourceToDestEdgeDistance > m_options.twoHopMaxSourceToDestEdgeM ||
                                    sourceToDestEdgeRssi < m_options.twoHopMinSourceToDestEdgeRssiDbm;
            if (!forceThree)
            {
                plan.nodes = {m_sourceIndex, destEdge, target};
                plan.policy = "destination-edge-2hop";
                return plan;
            }
            uint32_t sourceEdge = kNoIndex;
            double bestPairScore = std::numeric_limits<double>::infinity();
            const std::size_t srcN = std::min<std::size_t>(6, sourceEdges.size());
            const std::size_t dstN = std::min<std::size_t>(6, targetEdges.size());
            for (std::size_t a = 0; a < srcN; ++a)
            {
                for (std::size_t b = 0; b < dstN; ++b)
                {
                    const uint32_t se = sourceEdges[a], de = targetEdges[b];
                    if (se == de) continue;
                    const double backboneRssi = MeanRssi(se, de);
                    const double backboneDistance = CalculateDistance(m_placement[se].position, m_placement[de].position);
                    const double score = EdgeAccessScore(m_sourceIndex, se) +
                                         1.5 * EdgeAccessScore(target, de) +
                                         0.25 * backboneDistance +
                                         std::max(0.0, -100.0 - backboneRssi) * 6.0;
                    if (score < bestPairScore)
                    {
                        bestPairScore = score;
                        sourceEdge = se;
                        destEdge = de;
                    }
                }
            }
            if (sourceEdge == kNoIndex)
            {
                sourceEdge = sourceEdges.front();
                if (sourceEdge == destEdge && targetEdges.size() > 1) destEdge = targetEdges[1];
            }
            if (sourceEdge != destEdge)
            {
                plan.nodes = {m_sourceIndex, sourceEdge, destEdge, target};
                plan.policy = "source-edge-destination-edge-3hop";
            }
            else
            {
                plan.nodes = {m_sourceIndex, destEdge, target};
                plan.policy = "destination-edge-2hop-fallback";
            }
            return plan;
        }

        if (sourceEdgeRole && !targetEdgeRole)
        {
            if (targetEdges.empty()) return plan;
            uint32_t destEdge = targetEdges.front();
            if (destEdge == m_sourceIndex && targetEdges.size() > 1) destEdge = targetEdges[1];
            const bool far = endpointDistance > m_options.farDistanceM || floorGap >= m_options.farFloorGap || MeanRssi(m_sourceIndex, destEdge) < -95.0;
            if (!far && destEdge != m_sourceIndex)
            {
                plan.nodes = {m_sourceIndex, destEdge, target};
                plan.policy = "edge-to-destination-edge-2hop";
                return plan;
            }
            const uint32_t bridge = ChooseBridgeEdge(m_sourceIndex, destEdge);
            if (bridge != kNoIndex && bridge != destEdge)
            {
                plan.nodes = {m_sourceIndex, bridge, destEdge, target};
                plan.policy = "edge-bridge-destination-edge-3hop";
            }
            else if (destEdge != m_sourceIndex)
            {
                plan.nodes = {m_sourceIndex, destEdge, target};
                plan.policy = "edge-to-destination-edge-2hop-fallback";
            }
            return plan;
        }

        if (!sourceEdgeRole && targetEdgeRole)
        {
            if (sourceEdges.empty()) return plan;
            uint32_t sourceEdge = sourceEdges.front();
            if (sourceEdge == target && sourceEdges.size() > 1) sourceEdge = sourceEdges[1];
            const bool far = endpointDistance > m_options.farDistanceM || floorGap >= m_options.farFloorGap || MeanRssi(sourceEdge, target) < -95.0;
            if (!far)
            {
                plan.nodes = {m_sourceIndex, sourceEdge, target};
                plan.policy = "source-edge-to-edge-destination-2hop";
                return plan;
            }
            const uint32_t bridge = ChooseBridgeEdge(sourceEdge, target);
            if (bridge != kNoIndex)
            {
                plan.nodes = {m_sourceIndex, sourceEdge, bridge, target};
                plan.policy = "source-edge-bridge-to-edge-destination-3hop";
            }
            else
            {
                plan.nodes = {m_sourceIndex, sourceEdge, target};
                plan.policy = "source-edge-to-edge-destination-2hop-fallback";
            }
            return plan;
        }

        // Edge Router -> Edge Router: direct only if the local direct gate passed.
        // Otherwise use a relay Edge Router; this remains within TTL=3.
        const uint32_t bridge = ChooseBridgeEdge(m_sourceIndex, target);
        if (bridge != kNoIndex)
        {
            plan.nodes = {m_sourceIndex, bridge, target};
            plan.policy = "edge-backbone-2hop";
        }
        return plan;
    }

    void BuildV16RoutePlans()
    {
        m_plannedRoutes.assign(m_placement.size(), PlannedRoute{});
        for (uint32_t target = 0; target < m_placement.size(); ++target)
        {
            if (target == m_sourceIndex) continue;
            m_plannedRoutes[target] = PlanRouteTo(target);
        }
    }

    bool RouteMeetsV16Policy(const PacketRoute& route, uint32_t receiver) const
    {
        if (receiver == m_sourceIndex || route.hops.empty() || route.hops.size() > m_options.ttl || receiver >= m_plannedRoutes.size())
        {
            return false;
        }
        const auto& plan = m_plannedRoutes[receiver];
        if (plan.nodes.size() != route.hops.size() + 1 || plan.nodes.empty())
        {
            return false;
        }
        if (route.hops.front().from != plan.nodes.front() || route.hops.back().to != plan.nodes.back())
        {
            return false;
        }
        for (std::size_t i = 0; i < route.hops.size(); ++i)
        {
            if (route.hops[i].from != plan.nodes[i] || route.hops[i].to != plan.nodes[i + 1])
            {
                return false;
            }
        }
        return true;
    }

    void SetupChannelAndNodes()
    {
        m_nodes.Create(m_placement.size());
        MobilityHelper mobility;
        mobility.SetMobilityModel("ns3::ConstantPositionMobilityModel");
        mobility.Install(m_nodes);

        m_loss = CreateObject<BimObstacleLossModel>();
        m_loss->SetParameters(m_options.pathLossExponent,
                              31.7,
                              m_options.wallLossDb,
                              m_options.slabLossDb,
                              m_options.shadowSigmaDb);
        if (m_shObstacles)
        {
            m_loss->SetSharedObstacles(m_shObstacles);
        }
        else
        {
            m_loss->SetObstacles(m_obstacles);
        }
        Ptr<PropagationDelayModel> delay = CreateObject<ConstantSpeedPropagationDelayModel>();
        m_channel = CreateObject<LoraChannel>(m_loss, delay);

        m_enabled.assign(m_placement.size(), true);
        m_phys.resize(m_placement.size());
        m_seen.resize(m_placement.size());
        m_pendingForwards.resize(m_placement.size());
        m_agents.reserve(m_placement.size());
        for (uint32_t i = 0; i < m_placement.size(); ++i)
        {
            Ptr<MobilityModel> nodeMobility = m_nodes.Get(i)->GetObject<MobilityModel>();
            nodeMobility->SetPosition(m_placement[i].position);
            m_loss->RegisterNode(nodeMobility, m_placement[i].address);

            Ptr<SimpleGatewayLoraPhy> phy = CreateObject<SimpleGatewayLoraPhy>();
            phy->SetMobility(nodeMobility);
            phy->SetChannel(m_channel);
            phy->AddFrequency(m_frequencyHz);
            phy->AddReceptionPath(); // LLCC68-like single demodulator approximation
            m_channel->Add(phy);
            m_agents.push_back(std::make_unique<MeshAgent>(this, i));
            phy->SetReceiveOkCallback(MakeCallback(&MeshAgent::Receive, m_agents.back().get()));
            m_phys[i] = phy;
        }
    }

    void SelectEndpoints()
    {
        std::vector<uint32_t> gateways;
        for (uint32_t i = 0; i < m_placement.size(); ++i)
        {
            if (m_placement[i].IsGateway())
            {
                gateways.push_back(i);
            }
        }
        if (gateways.empty())
        {
            throw std::runtime_error("placement has no edge router/gateway");
        }

        if (!m_options.sink.empty())
        {
            const auto sink = m_indexByAddress.find(m_options.sink);
            if (sink == m_indexByAddress.end())
            {
                throw std::runtime_error("sink not found: " + m_options.sink);
            }
            m_sinkIndex = sink->second;
        }
        else
        {
            m_sinkIndex = gateways.front();
        }

        if (!m_options.source.empty())
        {
            const auto source = m_indexByAddress.find(m_options.source);
            if (source == m_indexByAddress.end())
            {
                throw std::runtime_error("source not found: " + m_options.source);
            }
            m_sourceIndex = source->second;
            return;
        }

        double stressDistance = -1.0;
        for (uint32_t i = 0; i < m_placement.size(); ++i)
        {
            if (m_placement[i].role != "terminal")
            {
                continue;
            }
            double score = 0.0;
            if (m_options.mode == "coverage")
            {
                score = std::numeric_limits<double>::infinity();
                for (const uint32_t gateway : gateways)
                {
                    score = std::min(score, CalculateDistance(m_placement[i].position,
                                                               m_placement[gateway].position));
                }
            }
            else
            {
                score = CalculateDistance(m_placement[i].position, m_placement[m_sinkIndex].position);
            }
            if (score > stressDistance)
            {
                stressDistance = score;
                m_sourceIndex = i;
            }
        }
    }

    void SendOrigin(uint32_t packetId)
    {
        if (!m_enabled[m_sourceIndex])
        {
            return;
        }
        Ptr<Packet> packet = Create<Packet>(m_options.payloadBytes + 16);
        GopherTag tag;
        tag.packetId = packetId;
        tag.origin = static_cast<uint16_t>(m_sourceIndex);
        tag.previousHop = static_cast<uint16_t>(m_sourceIndex);
        tag.target = static_cast<uint16_t>(m_sinkIndex);
        tag.ttl = m_options.ttl;
        tag.hops = 0;
        packet->AddPacketTag(tag);
        Remember(m_sourceIndex, (uint64_t(tag.origin) << 32) | tag.packetId);
        m_sentAt[packetId] = Simulator::Now();
        ++m_sent;
        RequestTransmit(m_sourceIndex, packet);
    }

    void SendPlannedOrigin(uint32_t packetId, uint32_t target)
    {
        if (!m_enabled[m_sourceIndex] || target >= m_plannedRoutes.size() || m_plannedRoutes[target].nodes.size() < 2)
        {
            return;
        }
        Ptr<Packet> packet = Create<Packet>(m_options.payloadBytes + 16);
        GopherTag tag;
        tag.packetId = packetId;
        tag.origin = static_cast<uint16_t>(m_sourceIndex);
        tag.previousHop = static_cast<uint16_t>(m_sourceIndex);
        tag.target = static_cast<uint16_t>(target);
        tag.ttl = m_options.ttl;
        tag.hops = 0;
        packet->AddPacketTag(tag);
        Remember(m_sourceIndex, (uint64_t(tag.origin) << 32) | tag.packetId);
        m_sentAt[packetId] = Simulator::Now();
        ++m_sent;
        RequestTransmit(m_sourceIndex, packet);
    }

    void RequestTransmit(uint32_t sender, Ptr<Packet> packet)
    {
        if (!m_enabled[sender])
        {
            return;
        }
        const Time now = Simulator::Now();
        if (now < m_channelBusyUntil)
        {
            GopherTag tag;
            packet->PeekPacketTag(tag);
            const Time cadBackoff = MilliSeconds(20 + (sender * 29 + tag.packetId * 11) % 80);
            Simulator::Schedule(m_channelBusyUntil - now + cadBackoff,
                                &MeshExperiment::RequestTransmit,
                                this,
                                sender,
                                packet);
            ++m_cadBusyRetries;
            return;
        }
        const Time airtime = LoraPhy::GetTimeOnAir(packet->GetSize(), m_txParams);
        m_channelBusyUntil = now + airtime;
        ++m_phyTransmissions;
        m_phys[sender]->Send(packet,
                             m_frequencyHz,
                             IQPolarity::UP,
                             m_txParams,
                             m_options.txPowerDbm);
    }

    void RequestPendingTransmit(uint32_t sender, uint64_t key, Ptr<Packet> packet)
    {
        auto pending = m_pendingForwards[sender].find(key);
        if (pending == m_pendingForwards[sender].end())
        {
            return;
        }
        if (!m_enabled[sender])
        {
            m_pendingForwards[sender].erase(pending);
            return;
        }
        const Time now = Simulator::Now();
        if (now < m_channelBusyUntil)
        {
            GopherTag tag;
            packet->PeekPacketTag(tag);
            const Time cadBackoff = MilliSeconds(20 + (sender * 29 + tag.packetId * 11) % 80);
            pending->second = Simulator::Schedule(m_channelBusyUntil - now + cadBackoff,
                                                  &MeshExperiment::RequestPendingTransmit,
                                                  this,
                                                  sender,
                                                  key,
                                                  packet);
            ++m_cadBusyRetries;
            return;
        }
        m_pendingForwards[sender].erase(pending);
        RequestTransmit(sender, packet);
    }

    bool Seen(uint32_t receiver, uint64_t key) const
    {
        const auto& ring = m_seen[receiver];
        return std::find(ring.begin(), ring.end(), key) != ring.end();
    }

    void Remember(uint32_t receiver, uint64_t key)
    {
        auto& ring = m_seen[receiver];
        if (std::find(ring.begin(), ring.end(), key) != ring.end())
        {
            return;
        }
        ring.push_back(key);
        const bool relayMemory = m_placement[receiver].IsRelayCapable() ||
                                 (m_options.terminalRelays && m_placement[receiver].role == "terminal");
        const std::size_t capacity = relayMemory ? 256 : 128;
        if (ring.size() > capacity)
        {
            ring.pop_front();
        }
    }

    PacketRoute BuildRouteTo(const GopherTag& tag, uint32_t receiver) const
    {
        PacketRoute route;
        route.packetId = tag.packetId;
        route.deliveredAtSeconds = Simulator::Now().GetSeconds();
        const auto sent = m_sentAt.find(tag.packetId);
        route.latencySeconds = sent == m_sentAt.end() ? 0.0 : (Simulator::Now() - sent->second).GetSeconds();
        route.gateway = m_placement[receiver].address;
        auto traceIt = m_receptionTrace.find(tag.packetId);
        if (traceIt != m_receptionTrace.end())
        {
            uint32_t current = receiver;
            const uint32_t origin = tag.origin;
            std::set<uint32_t> visited;
            while (current != origin && visited.insert(current).second)
            {
                const auto hop = traceIt->second.find(current);
                if (hop == traceIt->second.end())
                {
                    break;
                }
                route.hops.push_back(hop->second);
                current = hop->second.from;
            }
            std::reverse(route.hops.begin(), route.hops.end());
        }
        return route;
    }

    static double WeakestRssi(const PacketRoute& route)
    {
        double weakest = std::numeric_limits<double>::infinity();
        bool any = false;
        for (const auto& hop : route.hops)
        {
            if (std::isfinite(hop.rssiDbm))
            {
                weakest = std::min(weakest, hop.rssiDbm);
                any = true;
            }
        }
        return any ? weakest : -std::numeric_limits<double>::infinity();
    }

    void RecordReachability(const GopherTag& tag, uint32_t receiver, double rssi)
    {
        auto& stats = m_reachability[receiver];
        ++stats.receivedPackets;
        const auto sent = m_sentAt.find(tag.packetId);
        if (sent != m_sentAt.end())
        {
            stats.latencySumSeconds += (Simulator::Now() - sent->second).GetSeconds();
        }
        if (std::isfinite(rssi))
        {
            stats.lastHopRssiSumDbm += rssi;
            ++stats.lastHopRssiSamples;
        }
        PacketRoute route = BuildRouteTo(tag, receiver);
        const uint8_t hopCount = static_cast<uint8_t>(route.hops.size());
        const double weakest = WeakestRssi(route);
        if (!stats.hasRepresentative || hopCount < stats.minHops ||
            (hopCount == stats.minHops && weakest > stats.representativeWeakestRssiDbm))
        {
            stats.hasRepresentative = true;
            stats.minHops = hopCount;
            stats.representativeWeakestRssiDbm = weakest;
            stats.representative = std::move(route);
        }
    }

    void Deliver(const GopherTag& tag, uint32_t receiver, double rssi)
    {
        if (!m_deliveredPackets.insert(tag.packetId).second)
        {
            return;
        }
        const auto sent = m_sentAt.find(tag.packetId);
        double latencySeconds = 0.0;
        if (sent != m_sentAt.end())
        {
            latencySeconds = (Simulator::Now() - sent->second).GetSeconds();
            m_latencySumSeconds += latencySeconds;
        }
        m_hopHistogram[tag.hops]++;
        m_deliveryGateway[tag.packetId] = m_placement[receiver].address;
        if (std::isfinite(rssi))
        {
            m_deliveryRssi[tag.packetId] = rssi;
        }
        PacketRoute route = BuildRouteTo(tag, receiver);
        route.latencySeconds = latencySeconds;
        m_packetRoutes[tag.packetId] = std::move(route);
        if (m_failureIndex != kNoIndex && Simulator::Now().GetSeconds() >= m_options.failureAtSeconds &&
            !std::isfinite(m_firstRecoveryAtSeconds))
        {
            m_firstRecoveryAtSeconds = Simulator::Now().GetSeconds();
        }
    }

    void DisableRouter(uint32_t index)
    {
        m_enabled[index] = false;
    }

    void WriteResult(double toaSeconds) const
    {
        const std::filesystem::path outputPath(m_options.output);
        if (outputPath.has_parent_path())
        {
            std::filesystem::create_directories(outputPath.parent_path());
        }
        std::ofstream out(outputPath);
        if (!out)
        {
            throw std::runtime_error("cannot write result: " + m_options.output);
        }
        const double pdr = m_sent ? 100.0 * m_deliveredPackets.size() / m_sent : 0.0;
        const double latency = m_deliveredPackets.empty()
                                   ? 0.0
                                   : m_latencySumSeconds / m_deliveredPackets.size();
        const double recovery = std::isfinite(m_firstRecoveryAtSeconds)
                                    ? m_firstRecoveryAtSeconds - m_options.failureAtSeconds
                                    : -1.0;
        uint32_t reachableDestinations = 0;
        uint32_t fullPdrDestinations = 0;
        double destinationPdrSum = 0.0;
        if (m_options.mode == "reachability" || m_options.mode == "routed_reachability" || m_options.mode == "planned_reachability")
        {
            for (uint32_t i = 0; i < m_placement.size(); ++i)
            {
                if (i == m_sourceIndex)
                {
                    continue;
                }
                const auto& rs = m_reachability[i];
                const uint32_t requestedForDestination = m_options.mode == "planned_reachability" ? m_options.packets : m_sent;
                const double dpdr = requestedForDestination ? 100.0 * rs.receivedPackets / requestedForDestination : 0.0;
                destinationPdrSum += dpdr;
                if (rs.receivedPackets > 0)
                {
                    ++reachableDestinations;
                }
                if (requestedForDestination > 0 && rs.receivedPackets == requestedForDestination)
                {
                    ++fullPdrDestinations;
                }
            }
        }
        const uint32_t destinationCount = m_placement.size() > 0 ? static_cast<uint32_t>(m_placement.size() - 1) : 0;
        const double meanDestinationPdr = destinationCount ? destinationPdrSum / destinationCount : 0.0;
        const std::filesystem::path placementPath(m_options.placement);
        const std::string portablePlacement =
            (placementPath.parent_path().filename() / placementPath.filename()).generic_string();
        out << std::fixed << std::setprecision(6);
        out << "{\n";
        out << "  \"schema\": \"gopher-ns3-result-v1\",\n";
        out << "  \"model_status\": \"calibration-baseline-not-certified\",\n";
        out << "  \"mode\": \"" << JsonEscape(m_options.mode) << "\",\n";
        out << "  \"placement\": \"" << JsonEscape(portablePlacement) << "\",\n";
        out << "  \"seed\": " << m_options.seed << ",\n";
        out << "  \"run\": " << m_options.run << ",\n";
        out << "  \"nodes\": " << m_placement.size() << ",\n";
        out << "  \"source\": \"" << JsonEscape(m_placement[m_sourceIndex].address) << "\",\n";
        out << "  \"source_floor\": " << m_placement[m_sourceIndex].floorNumber << ",\n";
        out << "  \"sink\": \"" << JsonEscape(m_placement[m_sinkIndex].address) << "\",\n";
        out << "  \"failed_router\": \"" << JsonEscape(m_options.failedRouter) << "\",\n";
        out << "  \"radio\": {\"frequency_mhz\": 922.1, \"sf\": "
            << unsigned(m_options.spreadingFactor)
            << ", \"bandwidth_khz\": 125, \"coding_rate\": \"4/6\", \"tx_power_dbm\": "
            << m_options.txPowerDbm << ", \"crc\": false, \"airtime_s\": " << toaSeconds
            << "},\n";
        out << "  \"propagation\": {\"type\": \"bim-raycast-thickness-itu-p2040-logdistance-shadowing\", "
            << "\"path_loss_exponent\": " << m_options.pathLossExponent
            << ", \"reference_loss_db_at_1m\": 31.7"
            << ", \"frequency_mhz\": 922.1"
            << ", \"concrete_epsilon_real\": 5.24"
            << ", \"concrete_conductivity_model\": \"sigma=0.0462*f_GHz^0.7822\""
            << ", \"concrete_attenuation_model\": \"A=1636*sigma/sqrt(epsilon_r_prime) dB/m\""
            << ", \"material_loss_model\": \"L_concrete=A*f_ray_thickness_m\""
            << ", \"legacy_wall_loss_db_per_crossing\": " << m_options.wallLossDb
            << ", \"legacy_slab_loss_db_per_crossing\": " << m_options.slabLossDb
            << ", \"shadow_sigma_db\": " << m_options.shadowSigmaDb
            << ", \"receiver_sensitivity_dbm_reference\": " << m_options.receiverSensitivityDbm
            << ", \"obstacle_file\": \"" << JsonEscape(m_options.obstacles) << "\"},\n";
        out << "  \"traffic\": {\"requested_packets\": " << m_options.packets
            << ", \"sent_packets\": " << m_sent << ", \"payload_bytes\": "
            << m_options.payloadBytes << ", \"ttl\": " << unsigned(m_options.ttl)
            << ", \"interval_s\": " << m_intervalSeconds << "},\n";
        out << "  \"metrics\": {\"delivered_packets\": " << m_deliveredPackets.size()
            << ", \"pdr_percent\": " << pdr << ", \"mean_latency_s\": " << latency
            << ", \"recovery_time_s\": " << recovery
            << ", \"phy_transmissions\": " << m_phyTransmissions
            << ", \"terminal_relays_enabled\": " << (m_options.terminalRelays ? "true" : "false")
            << ", \"relay_forwards_scheduled\": " << m_relayForwardsScheduled
            << ", \"relay_forwards_suppressed\": " << m_relayForwardsSuppressed
            << ", \"cad_busy_retries\": " << m_cadBusyRetries
            << ", \"duplicate_drops\": " << m_duplicateDrops
            << ", \"malformed_drops\": " << m_malformedDrops
            << ", \"policy_rejected_receptions\": " << m_policyRejectedReceptions
            << ", \"reachable_destinations\": " << reachableDestinations
            << ", \"destination_count\": " << destinationCount
            << ", \"full_pdr_destinations\": " << fullPdrDestinations
            << ", \"mean_destination_pdr_percent\": " << meanDestinationPdr << "},\n";
        out << "  \"routing_policy\": {\"name\": \"v16-destination-oriented-ttl3\", "
            << "\"terminal_relays\": false, \"edge_router_relays\": true, "
            << "\"direct_max_distance_m\": " << m_options.directMaxDistanceM
            << ", \"direct_min_mean_rssi_dbm\": " << m_options.directMinMeanRssiDbm
            << ", \"direct_max_floor_gap\": " << m_options.directMaxFloorGap
            << ", \"max_wireless_hops\": " << unsigned(m_options.ttl)
            << "},\n";
        out << "  \"hop_histogram\": {";
        bool first = true;
        for (const auto& [hops, count] : m_hopHistogram)
        {
            if (!first)
            {
                out << ", ";
            }
            first = false;
            out << "\"" << unsigned(hops) << "\": " << count;
        }
        out << "},\n";
        out << "  \"coverage_map\": [\n";
        first = true;
        for (uint32_t terminal = 0; terminal < m_placement.size(); ++terminal)
        {
            if (m_placement[terminal].role != "terminal")
            {
                continue;
            }
            double bestRssi = -std::numeric_limits<double>::infinity();
            std::string bestGateway;
            Ptr<MobilityModel> terminalMobility = m_nodes.Get(terminal)->GetObject<MobilityModel>();
            for (uint32_t gateway = 0; gateway < m_placement.size(); ++gateway)
            {
                if (!m_placement[gateway].IsGateway())
                {
                    continue;
                }
                Ptr<MobilityModel> gatewayMobility = m_nodes.Get(gateway)->GetObject<MobilityModel>();
                const double rssi = m_loss->CalcMeanRxPower(m_options.txPowerDbm,
                                                             terminalMobility,
                                                             gatewayMobility);
                if (rssi > bestRssi)
                {
                    bestRssi = rssi;
                    bestGateway = m_placement[gateway].address;
                }
            }
            if (!first)
            {
                out << ",\n";
            }
            first = false;
            const uint32_t bestGatewayIndex = m_indexByAddress.at(bestGateway);
            Ptr<MobilityModel> bestGatewayMobility =
                m_nodes.Get(bestGatewayIndex)->GetObject<MobilityModel>();
            const ObstacleInfo bestObstacle =
                m_loss->GetObstacleInfo(terminalMobility, bestGatewayMobility);
            const double margin = bestRssi - m_options.receiverSensitivityDbm;
            const double availability = m_options.shadowSigmaDb > 0.0
                                            ? NormalCdf(margin / m_options.shadowSigmaDb)
                                            : (margin >= 0.0 ? 1.0 : 0.0);
            out << "    {\"address\": \"" << JsonEscape(m_placement[terminal].address)
                << "\", \"floor\": " << m_placement[terminal].floorNumber
                << ", \"best_gateway\": \"" << JsonEscape(bestGateway)
                << "\", \"predicted_mean_rssi_dbm\": " << bestRssi
                << ", \"link_margin_db\": " << margin
                << ", \"wall_crossings\": " << bestObstacle.wallCrossings
                << ", \"slab_crossings\": " << bestObstacle.slabCrossings
                << ", \"wall_path_m\": " << bestObstacle.wallPathMeters
                << ", \"slab_path_m\": " << bestObstacle.slabPathMeters
                << ", \"wall_material_loss_db\": " << bestObstacle.wallMaterialLossDb
                << ", \"slab_material_loss_db\": " << bestObstacle.slabMaterialLossDb
                << ", \"material_loss_db\": " << bestObstacle.materialLossDb
                << ", \"distance_m\": " << bestObstacle.distanceMeters
                << ", \"analytical_link_availability\": " << availability << "}";
        }
        out << "\n  ],\n";
        out << "  \"gateway_receipts\": {";
        first = true;
        for (const auto& [address, stats] : m_gatewayStats)
        {
            if (!first)
            {
                out << ", ";
            }
            first = false;
            const double meanRssi = stats.first ? stats.second / stats.first : 0.0;
            out << "\"" << JsonEscape(address) << "\": {\"packets\": " << stats.first
                << ", \"mean_rssi_dbm\": " << meanRssi << "}";
        }
        out << "},\n";
        out << "  \"reachability_map\": [\n";
        first = true;
        if (m_options.mode == "reachability" || m_options.mode == "routed_reachability" || m_options.mode == "planned_reachability")
        {
            for (uint32_t target = 0; target < m_placement.size(); ++target)
            {
                if (target == m_sourceIndex)
                {
                    continue;
                }
                const auto& rs = m_reachability[target];
                const uint32_t targetRequested = m_options.mode == "planned_reachability" ? m_options.packets : m_sent;
                const double targetPdr = targetRequested ? 100.0 * rs.receivedPackets / targetRequested : 0.0;
                const double meanLatencyTarget = rs.receivedPackets ? rs.latencySumSeconds / rs.receivedPackets : 0.0;
                const double meanLastRssi = rs.lastHopRssiSamples ? rs.lastHopRssiSumDbm / rs.lastHopRssiSamples : -999.0;
                if (!first)
                {
                    out << ",\n";
                }
                first = false;
                out << "    {\"address\": \"" << JsonEscape(m_placement[target].address)
                    << "\", \"label\": \"" << JsonEscape(m_placement[target].label)
                    << "\", \"role\": \"" << JsonEscape(m_placement[target].role)
                    << "\", \"floor\": " << m_placement[target].floorNumber
                    << ", \"received_packets\": " << rs.receivedPackets
                    << ", \"pdr_percent\": " << targetPdr
                    << ", \"mean_latency_s\": " << meanLatencyTarget
                    << ", \"mean_last_hop_rssi_dbm\": " << meanLastRssi
                    << ", \"min_hops\": " << (rs.hasRepresentative ? unsigned(rs.minHops) : 0)
                    << ", \"planned_hops\": " << (target < m_plannedRoutes.size() && !m_plannedRoutes[target].nodes.empty() ? m_plannedRoutes[target].nodes.size() - 1 : 0)
                    << ", \"route_policy\": \"" << JsonEscape(target < m_plannedRoutes.size() ? m_plannedRoutes[target].policy : std::string()) << "\""
                    << ", \"planned_path\": [";
                if (target < m_plannedRoutes.size() && !m_plannedRoutes[target].nodes.empty())
                {
                    for (std::size_t pi = 0; pi < m_plannedRoutes[target].nodes.size(); ++pi)
                    {
                        if (pi) out << ", ";
                        out << "\"" << JsonEscape(m_placement[m_plannedRoutes[target].nodes[pi]].address) << "\"";
                    }
                }
                out << "], \"representative_path\": [";
                if (rs.hasRepresentative && !rs.representative.hops.empty())
                {
                    out << "\"" << JsonEscape(m_placement[rs.representative.hops.front().from].address) << "\"";
                    for (const auto& hop : rs.representative.hops)
                    {
                        out << ", \"" << JsonEscape(m_placement[hop.to].address) << "\"";
                    }
                }
                out << "], \"weakest_hop_rssi_dbm\": "
                    << (rs.hasRepresentative ? rs.representativeWeakestRssiDbm : -999.0)
                    << ", \"hops\": [";
                bool firstReachHop = true;
                if (rs.hasRepresentative)
                {
                    for (const auto& hop : rs.representative.hops)
                    {
                        if (!firstReachHop)
                        {
                            out << ", ";
                        }
                        firstReachHop = false;
                        out << "{\"from\": \"" << JsonEscape(m_placement[hop.from].address)
                            << "\", \"to\": \"" << JsonEscape(m_placement[hop.to].address)
                            << "\", \"received_at_s\": " << hop.receivedAtSeconds
                            << ", \"rssi_dbm\": " << hop.rssiDbm
                            << ", \"distance_m\": " << hop.distanceMeters
                            << ", \"wall_crossings\": " << hop.wallCrossings
                            << ", \"slab_crossings\": " << hop.slabCrossings
                            << ", \"wall_path_m\": " << hop.wallPathMeters
                            << ", \"slab_path_m\": " << hop.slabPathMeters
                            << ", \"wall_material_loss_db\": " << hop.wallMaterialLossDb
                            << ", \"slab_material_loss_db\": " << hop.slabMaterialLossDb
                            << ", \"material_loss_db\": " << hop.materialLossDb
                            << ", \"ttl\": " << unsigned(hop.ttl)
                            << ", \"relay_hops\": " << unsigned(hop.hops) << "}";
                    }
                }
                out << "]}";
            }
        }
        out << "\n  ],\n";
        out << "  \"packet_routes\": [\n";
        first = true;
        for (const auto& [packetId, route] : m_packetRoutes)
        {
            if (!first)
            {
                out << ",\n";
            }
            first = false;
            out << "    {\"packet_id\": " << packetId
                << ", \"delivered_at_s\": " << route.deliveredAtSeconds
                << ", \"latency_s\": " << route.latencySeconds
                << ", \"gateway\": \"" << JsonEscape(route.gateway) << "\", \"hops\": [";
            bool firstHop = true;
            for (const auto& hop : route.hops)
            {
                if (!firstHop)
                {
                    out << ", ";
                }
                firstHop = false;
                out << "{\"from\": \"" << JsonEscape(m_placement[hop.from].address)
                    << "\", \"to\": \"" << JsonEscape(m_placement[hop.to].address)
                    << "\", \"received_at_s\": " << hop.receivedAtSeconds
                    << ", \"rssi_dbm\": " << hop.rssiDbm
                    << ", \"distance_m\": " << hop.distanceMeters
                    << ", \"wall_crossings\": " << hop.wallCrossings
                    << ", \"slab_crossings\": " << hop.slabCrossings
                    << ", \"wall_path_m\": " << hop.wallPathMeters
                    << ", \"slab_path_m\": " << hop.slabPathMeters
                    << ", \"wall_material_loss_db\": " << hop.wallMaterialLossDb
                    << ", \"slab_material_loss_db\": " << hop.slabMaterialLossDb
                    << ", \"material_loss_db\": " << hop.materialLossDb
                    << ", \"ttl\": " << unsigned(hop.ttl)
                    << ", \"relay_hops\": " << unsigned(hop.hops) << "}";
            }
            out << "]}";
        }
        out << "\n  ],\n";
        out << "  \"packet_receptions\": [\n";
        bool firstReceptionPacket = true;
        if (m_options.mode != "reachability" && m_options.mode != "routed_reachability" && m_options.mode != "planned_reachability")
        for (const auto& [packetId, receiverMap] : m_receptionTrace)
        {
            std::map<uint32_t, uint32_t> actualNextBySender;
            const auto routeIt = m_packetRoutes.find(packetId);
            if (routeIt != m_packetRoutes.end())
            {
                for (const auto& hop : routeIt->second.hops)
                {
                    actualNextBySender[hop.from] = hop.to;
                }
            }

            std::map<uint32_t, std::vector<HopTrace>> bySender;
            for (const auto& [receiverIndex, hop] : receiverMap)
            {
                if (m_placement[receiverIndex].IsRelayCapable())
                {
                    bySender[hop.from].push_back(hop);
                }
            }

            std::vector<HopTrace> events;
            for (auto& [senderIndex, senderEvents] : bySender)
            {
                const auto actualIt = actualNextBySender.find(senderIndex);
                const uint32_t actualNext = actualIt == actualNextBySender.end() ? kNoIndex : actualIt->second;
                std::sort(senderEvents.begin(), senderEvents.end(), [actualNext](const HopTrace& a, const HopTrace& b) {
                    const bool aActual = a.to == actualNext;
                    const bool bActual = b.to == actualNext;
                    if (aActual != bActual)
                    {
                        return aActual > bActual;
                    }
                    if (a.rssiDbm != b.rssiDbm)
                    {
                        return a.rssiDbm > b.rssiDbm;
                    }
                    return a.to < b.to;
                });
                const std::size_t keep = std::min<std::size_t>(4, senderEvents.size());
                events.insert(events.end(), senderEvents.begin(), senderEvents.begin() + keep);
            }
            if (events.empty())
            {
                continue;
            }
            std::sort(events.begin(), events.end(), [](const HopTrace& a, const HopTrace& b) {
                if (a.receivedAtSeconds != b.receivedAtSeconds)
                {
                    return a.receivedAtSeconds < b.receivedAtSeconds;
                }
                if (a.from != b.from)
                {
                    return a.from < b.from;
                }
                return a.to < b.to;
            });
            if (!firstReceptionPacket)
            {
                out << ",\n";
            }
            firstReceptionPacket = false;
            out << "    {\"packet_id\": " << packetId << ", \"events\": [";
            bool firstEvent = true;
            for (const auto& event : events)
            {
                if (!firstEvent)
                {
                    out << ", ";
                }
                firstEvent = false;
                out << "{\"from\": \"" << JsonEscape(m_placement[event.from].address)
                    << "\", \"to\": \"" << JsonEscape(m_placement[event.to].address)
                    << "\", \"received_at_s\": " << event.receivedAtSeconds
                    << ", \"rssi_dbm\": " << event.rssiDbm
                    << ", \"distance_m\": " << event.distanceMeters
                    << ", \"wall_crossings\": " << event.wallCrossings
                    << ", \"slab_crossings\": " << event.slabCrossings
                    << ", \"ttl\": " << unsigned(event.ttl)
                    << ", \"relay_hops\": " << unsigned(event.hops) << "}";
            }
            out << "]}";
        }
        out << "\n  ]\n";
        out << "}\n";
    }


  public:
    // ------------------------------------------------------------------ V17 self-heal test
    // One (source, target) attempt: normal delivery -> failure injection -> recovery.
    // Recovery rule (same as v17/selfheal-core.js with route_error_notify, link-margin failover
    // and distinguish_weak_links enabled): per-hop ACK, ACK timeout, route error notice sent
    // back along the traversed path, failover path chosen by link margin.
    // Every frame (data, ACK, notice) is transmitted through the ns-3 LoRa PHY and channel.
    SelfHealOutcome RunSelfHealPair(const std::vector<PlacementNode>& placement,
                                    const ObstacleMap* obstacles,
                                    const std::vector<double>* meanRssi,
                                    uint64_t run,
                                    uint32_t source,
                                    uint32_t target,
                                    SfcRng& rng)
    {
        m_selfHeal = true;
        m_placement = placement;
        for (uint32_t i = 0; i < m_placement.size(); ++i)
        {
            m_indexByAddress[m_placement[i].address] = i;
        }
        m_shObstacles = obstacles;
        m_shMean = meanRssi;
        RngSeedManager::SetSeed(m_options.seed);
        RngSeedManager::SetRun(run);
        SetupChannelAndNodes();
        // Fixed stream: the shadowing sequence depends only on (seed, run), not on how many
        // attempts ran earlier in this process.
        m_loss->AssignStreams(1);

        m_sourceIndex = source;
        m_sinkIndex = target;
        m_shTarget = target;
        m_shRng = &rng;
        SelfHealOutcome outcome;
        const PlannedRoute plan = PlanRouteTo(target);
        if (plan.nodes.empty())
        {
            outcome.reason = "no_plan";
            return outcome;
        }
        if (plan.nodes.size() < 3)
        {
            outcome.reason = "direct_pair";
            return outcome;
        }
        m_shV16Plan = plan.nodes;
        const double failurePhase = rng.Next();

        const uint32_t dataBytes = m_options.payloadBytes + 16;
        const uint32_t ackBytes = m_options.ackPayloadBytes + 16;
        const double symbolS = std::pow(2.0, m_options.spreadingFactor) / m_txParams.bandwidthHz;
        m_shAckBytes = ackBytes;
        m_shDataAirtime = LoraPhy::GetTimeOnAir(dataBytes, m_txParams);
        m_shAckAirtime = LoraPhy::GetTimeOnAir(ackBytes, m_txParams);
        m_shAckTimeout = m_shAckAirtime + Seconds(m_options.ackGuardSymbols * symbolS);
        m_intervalSeconds = std::max(m_options.intervalSeconds, 3.0 * m_shDataAirtime.GetSeconds() * 1.3);
        m_startTimeSeconds = 1.0;
        m_shStrongFloor = m_options.receiverSensitivityDbm +
                          m_options.failoverMinMarginSigma * m_options.shadowSigmaDb;
        m_shFailureAt = m_startTimeSeconds + m_options.warmupPackets * m_intervalSeconds +
                        failurePhase * m_intervalSeconds;
        m_shDeadline = m_shFailureAt + m_options.recoveryLimitS;

        Simulator::Schedule(Seconds(m_startTimeSeconds), &MeshExperiment::ShOriginate, this, uint32_t(0));
        Simulator::Schedule(Seconds(m_shFailureAt), &MeshExperiment::ShInjectFailure, this);
        Simulator::Stop(Seconds(m_shDeadline));
        Simulator::Run();

        outcome.failureAt = m_shFailureAt;
        outcome.deadline = m_shDeadline;
        outcome.transmissions = m_shTransmissions;
        outcome.ackTimeouts = m_shAckTimeouts;
        outcome.notices = m_shNotices;
        outcome.phyTransmissions = m_phyTransmissions;
        outcome.cadBusyRetries = m_cadBusyRetries;
        outcome.belowSensitivity = m_shBelowSensitivity;
        if (!m_shAbort.empty())
        {
            outcome.reason = m_shAbort;
            return outcome;
        }
        outcome.ok = true;
        outcome.failed = m_shFailed;
        outcome.prePath = m_shBaseline.path;
        outcome.recovered = m_shRecovered;
        if (m_shRecovered)
        {
            outcome.postPath = m_shRecovery.path;
            outcome.recoveredAt = m_shRecovery.time;
            outcome.recoveryS = m_shRecovery.time - m_shFailureAt;
            outcome.recoveryOriginAt = m_shOriginAt[m_shRecovery.packetId];
        }
        return outcome;
    }

    // Break the channel <-> PHY reference cycle so repeated attempts do not accumulate memory.
    void ReleaseSelfHeal()
    {
        for (auto& phy : m_phys)
        {
            phy->SetChannel(nullptr);
        }
        m_phys.clear();
        m_channel = nullptr;
        m_loss = nullptr;
        m_nodes = NodeContainer();
        m_shFrames.clear();
        m_shPending.clear();
    }

    double SelfHealDataAirtimeS() const { return m_shDataAirtime.GetSeconds(); }
    double SelfHealAckAirtimeS() const { return m_shAckAirtime.GetSeconds(); }
    double SelfHealAckTimeoutS() const { return m_shAckTimeout.GetSeconds(); }
    double SelfHealIntervalS() const { return m_intervalSeconds; }

  private:
    struct ShCopy
    {
        uint32_t packetId{0};
        std::vector<uint32_t> path; // nodes already traversed, ending with the current holder
        std::vector<uint32_t> rest; // remaining planned nodes
        bool avoided{false};
        bool noDirect{false};
    };

    enum class ShKind
    {
        DATA,
        ACK,
        NOTICE
    };

    struct ShFrame
    {
        ShKind kind{ShKind::DATA};
        uint32_t from{0};
        uint32_t to{0};
        ShCopy copy;                    // DATA
        uint32_t ackFor{0};             // ACK: frame id being acknowledged
        std::vector<uint32_t> upstream; // NOTICE: remaining nodes to inform (to == upstream[0])
        uint32_t downNode{0};           // NOTICE: neighbour reported as not responding
        bool linkOnly{false};           // NOTICE: report a bad link instead of a dead node
        uint64_t badLink{0};
    };

    struct ShDelivery
    {
        double time{0.0};
        uint32_t packetId{0};
        std::vector<uint32_t> path;
        bool avoided{false};
    };

    void ShTrace(const char* what, uint32_t a, uint32_t b, uint32_t packetId) const
    {
        if (m_options.trace)
        {
            std::cout << std::fixed << std::setprecision(3) << Simulator::Now().GetSeconds() << " " << what << " #"
                      << packetId << " " << m_placement[a].address << ">" << m_placement[b].address << " "
                      << std::setprecision(1) << ShMean(a, b) << std::endl;
        }
    }

    static uint64_t ShLinkKey(uint32_t a, uint32_t b)
    {
        return a < b ? uint64_t(a) * 65536 + b : uint64_t(b) * 65536 + a;
    }

    double ShMean(uint32_t a, uint32_t b) const
    {
        return (*m_shMean)[std::size_t(a) * m_placement.size() + b];
    }

    // Failover path selection by link margin: among paths whose every link has mean RSSI
    // >= sensitivity + k*sigma choose the fewest hops, then the strongest bottleneck; if no
    // such path exists use the path with the strongest bottleneck.
    std::vector<uint32_t> ShPlanByLinkMargin(uint32_t from,
                                             uint32_t target,
                                             const std::set<uint32_t>& excl,
                                             uint32_t maxHops,
                                             const std::set<uint64_t>* badLinks,
                                             bool allowBad,
                                             bool strongOnly) const
    {
        std::vector<uint32_t> best;
        double bestBottleneck = 0.0;
        bool bestOk = false;
        bool hasBest = false;
        const bool filterBad = badLinks && !badLinks->empty() && !allowBad;
        auto offer = [&](const std::vector<uint32_t>& nodes, double bottleneck) {
            if (filterBad)
            {
                for (std::size_t i = 0; i + 1 < nodes.size(); ++i)
                {
                    if (badLinks->count(ShLinkKey(nodes[i], nodes[i + 1])))
                    {
                        return;
                    }
                }
            }
            const bool ok = bottleneck >= m_shStrongFloor;
            bool better = false;
            if (!hasBest)
            {
                better = true;
            }
            else if (ok != bestOk)
            {
                better = ok;
            }
            else if (ok && nodes.size() != best.size())
            {
                better = nodes.size() < best.size();
            }
            else
            {
                better = bottleneck > bestBottleneck + 1e-9;
            }
            if (better)
            {
                best = nodes;
                bestBottleneck = bottleneck;
                bestOk = ok;
                hasBest = true;
            }
        };
        // Direct delivery follows the V16 policy: last hop sent by an Edge Router, or the
        // local-direct gate.
        if (maxHops >= 1 && (m_placement[from].IsRelayCapable() || IsLocalDirectAllowed(from, target)))
        {
            offer({from, target}, ShMean(from, target));
        }
        if (maxHops >= 2)
        {
            for (uint32_t a = 0; a < m_placement.size(); ++a)
            {
                if (!m_placement[a].IsRelayCapable() || a == from || a == target || excl.count(a))
                {
                    continue;
                }
                const double r1 = ShMean(from, a);
                offer({from, a, target}, std::min(r1, ShMean(a, target)));
                if (maxHops < 3)
                {
                    continue;
                }
                for (uint32_t b = 0; b < m_placement.size(); ++b)
                {
                    if (!m_placement[b].IsRelayCapable() || b == a || b == from || b == target || excl.count(b))
                    {
                        continue;
                    }
                    offer({from, a, b, target}, std::min({r1, ShMean(a, b), ShMean(b, target)}));
                }
            }
        }
        if (strongOnly)
        {
            return hasBest && bestOk ? best : std::vector<uint32_t>{};
        }
        if (!hasBest)
        {
            // Allow links recorded as bad again only when nothing else is left.
            if (filterBad)
            {
                return ShPlanByLinkMargin(from, target, excl, maxHops, badLinks, true, false);
            }
            if (m_options.skipHopelessLinks)
            {
                return {};
            }
            return maxHops >= 1 ? std::vector<uint32_t>{from, target} : std::vector<uint32_t>{};
        }
        // A path whose weakest link is below the receiver sensitivity succeeds less than half
        // of the time per link; sending on it only occupies the channel.
        if (m_options.skipHopelessLinks && !bestOk && bestBottleneck < m_options.receiverSensitivityDbm)
        {
            return {};
        }
        return best;
    }

    void ShOriginate(uint32_t packetId)
    {
        const double now = Simulator::Now().GetSeconds();
        if (now > m_shDeadline || m_shRecovered)
        {
            return;
        }
        m_shOriginAt[packetId] = now;
        const std::set<uint32_t>& known = m_shDown[m_sourceIndex];
        const std::set<uint64_t>& bad = m_shBad[m_sourceIndex];
        std::vector<uint32_t> plan;
        if (known.empty() && bad.empty())
        {
            plan = m_shV16Plan; // nothing known: V16 planned route
        }
        else
        {
            plan = ShPlanByLinkMargin(m_sourceIndex, m_shTarget, known, m_options.ttl, &bad, false, false);
        }
        if (plan.size() >= 2)
        {
            ShCopy copy;
            copy.packetId = packetId;
            copy.path = {m_sourceIndex};
            copy.rest.assign(plan.begin() + 1, plan.end());
            ShTransmit(copy, 0, 0);
        }
        Simulator::Schedule(Seconds(m_intervalSeconds), &MeshExperiment::ShOriginate, this, packetId + 1);
    }

    void ShInjectFailure()
    {
        // The pre-failure path is the route of the last packet actually delivered so far.
        if (m_shDeliveries.empty())
        {
            m_shAbort = "no_baseline_delivery";
            Simulator::Stop();
            return;
        }
        const ShDelivery& last = m_shDeliveries.back();
        if (last.path.size() < 3)
        {
            m_shAbort = "no_relay_on_pre_path";
            Simulator::Stop();
            return;
        }
        const uint32_t relays = static_cast<uint32_t>(last.path.size() - 2);
        const uint32_t candidate = last.path[1 + m_shRng->Int(relays)];
        if (m_options.requireBypassPath &&
            ShPlanByLinkMargin(m_sourceIndex, m_shTarget, {candidate}, m_options.ttl, nullptr, false, true).empty())
        {
            m_shAbort = "no_bypass";
            Simulator::Stop();
            return;
        }
        ShTrace("FAIL", candidate, candidate, 0);
        m_shBaseline = last;
        m_shFailed = candidate;
        m_enabled[candidate] = false;
    }

    uint32_t ShNewFrame(const ShFrame& frame)
    {
        const uint32_t id = m_shNextFrameId++;
        m_shFrames[id] = frame;
        return id;
    }

    // CAD (same channel-busy rule as the V16 RequestTransmit), then PHY transmission.
    void ShSend(uint32_t sender, uint32_t frameId, uint32_t bytes, uint32_t tries, uint32_t failovers)
    {
        if (!m_enabled[sender])
        {
            return;
        }
        const Time now = Simulator::Now();
        if (now < m_channelBusyUntil)
        {
            const Time cadBackoff = MilliSeconds(20 + (sender * 29 + frameId * 11) % 80);
            Simulator::Schedule(m_channelBusyUntil - now + cadBackoff,
                                &MeshExperiment::ShSend,
                                this,
                                sender,
                                frameId,
                                bytes,
                                tries,
                                failovers);
            ++m_cadBusyRetries;
            return;
        }
        {
            const ShFrame& f = m_shFrames[frameId];
            ShTrace(f.kind == ShKind::DATA ? "tx-data" : f.kind == ShKind::ACK ? "tx-ack" : "tx-notice", f.from, f.to,
                    f.kind == ShKind::DATA ? f.copy.packetId : 0);
        }
        Ptr<Packet> packet = Create<Packet>(bytes);
        GopherTag tag;
        tag.packetId = frameId;
        tag.origin = static_cast<uint16_t>(m_sourceIndex);
        tag.previousHop = static_cast<uint16_t>(sender);
        tag.target = static_cast<uint16_t>(m_shFrames[frameId].to);
        packet->AddPacketTag(tag);
        const Time airtime = LoraPhy::GetTimeOnAir(bytes, m_txParams);
        m_channelBusyUntil = now + airtime;
        ++m_phyTransmissions;
        if (m_shFrames[frameId].kind == ShKind::DATA)
        {
            ++m_shTransmissions;
            m_shPending[frameId] = Simulator::Schedule(airtime + m_shAckTimeout,
                                                       &MeshExperiment::ShAckTimeout,
                                                       this,
                                                       frameId,
                                                       tries,
                                                       failovers);
        }
        m_phys[sender]->Send(packet, m_frequencyHz, IQPolarity::UP, m_txParams, m_options.txPowerDbm);
    }

    void ShTransmit(ShCopy copy, uint32_t tries, uint32_t failovers)
    {
        if (copy.rest.empty())
        {
            return;
        }
        ShFrame frame;
        frame.kind = ShKind::DATA;
        frame.from = copy.path.back();
        frame.to = copy.rest.front();
        frame.copy = std::move(copy);
        const uint32_t sender = frame.from;
        if (!m_enabled[sender])
        {
            return;
        }
        ShSend(sender, ShNewFrame(frame), m_options.payloadBytes + 16, tries, failovers);
    }

    void ShNotify(uint32_t from, std::vector<uint32_t> upstream, uint32_t downNode, bool linkOnly, uint64_t badLink)
    {
        if (upstream.empty() || !m_enabled[from])
        {
            return;
        }
        ++m_shNotices;
        ShFrame frame;
        frame.kind = ShKind::NOTICE;
        frame.from = from;
        frame.to = upstream.front();
        frame.upstream = std::move(upstream);
        frame.downNode = downNode;
        frame.linkOnly = linkOnly;
        frame.badLink = badLink;
        ShSend(from, ShNewFrame(frame), m_shAckBytes, 0, 0);
    }

    void ShAckTimeout(uint32_t frameId, uint32_t tries, uint32_t failovers)
    {
        m_shPending.erase(frameId);
        const ShFrame frame = m_shFrames[frameId];
        const ShCopy& copy = frame.copy;
        const uint32_t u = frame.from;
        const uint32_t v = frame.to;
        if (!m_enabled[u])
        {
            return;
        }
        ++m_shAckTimeouts;
        ShTrace("ack-timeout", u, v, copy.packetId);
        if (tries < m_options.sameHopRetries)
        {
            ShTransmit(copy, tries + 1, failovers);
            return;
        }
        if (failovers >= m_options.maxFailoverPerHop)
        {
            return;
        }
        const double now = Simulator::Now().GetSeconds();
        const bool avoided = copy.avoided || (m_shFailed != kNoIndex && v == m_shFailed && now >= m_shFailureAt);
        // No response over a strong link -> the neighbour is treated as failed.
        // No response over a weak link (or from the target itself) -> only that link is bad.
        const bool linkOnly = v == m_shTarget || ShMean(u, v) < m_shStrongFloor;
        if (linkOnly)
        {
            m_shBad[u].insert(ShLinkKey(u, v));
        }
        else
        {
            m_shDown[u].insert(v);
        }
        std::set<uint32_t> excl = m_shDown[u];
        excl.insert(copy.path.begin(), copy.path.end());
        excl.erase(m_shTarget);
        const uint32_t remaining = m_options.ttl - static_cast<uint32_t>(copy.path.size() - 1);
        const std::vector<uint32_t> plan = ShPlanByLinkMargin(u, m_shTarget, excl, remaining, &m_shBad[u], false, false);
        if (plan.size() < 2)
        {
            if (m_options.skipHopelessLinks && copy.path.size() > 1)
            {
                // No usable path from here: report upstream so the source can re-route.
                std::vector<uint32_t> upstream(copy.path.rbegin() + 1, copy.path.rend());
                ShNotify(u, std::move(upstream), v, linkOnly, ShLinkKey(u, v));
            }
            return;
        }
        ShCopy next;
        next.packetId = copy.packetId;
        next.path = copy.path;
        next.rest.assign(plan.begin() + 1, plan.end());
        next.avoided = avoided;
        next.noDirect = copy.noDirect;
        if (copy.path.size() > 1)
        {
            // Send the route error notice first (header-only frame), then the failover copy.
            std::vector<uint32_t> upstream(copy.path.rbegin() + 1, copy.path.rend());
            ShNotify(u, std::move(upstream), v, linkOnly, ShLinkKey(u, v));
            Simulator::Schedule(m_shAckAirtime, &MeshExperiment::ShTransmit, this, next, uint32_t(0), failovers + 1);
        }
        else
        {
            ShTransmit(next, 0, failovers + 1);
        }
    }

    void ShOnReceive(uint32_t receiver, Ptr<const Packet> original)
    {
        GopherTag tag;
        if (!original->PeekPacketTag(tag))
        {
            return;
        }
        const auto found = m_shFrames.find(tag.packetId);
        if (found == m_shFrames.end() || found->second.to != receiver)
        {
            return; // overheard frame addressed to another node
        }
        LoraTag radioTag;
        double rssi = std::numeric_limits<double>::quiet_NaN();
        if (original->PeekPacketTag(radioTag))
        {
            rssi = radioTag.GetReceivePower();
        }
        // The ns-3 gateway PHY accepts SF9 down to -135 dBm. The test uses the configured
        // receiver sensitivity, so weaker receptions are discarded here.
        if (!(rssi >= m_options.receiverSensitivityDbm))
        {
            ++m_shBelowSensitivity;
            return;
        }
        const ShFrame frame = found->second;
        ShTrace(frame.kind == ShKind::DATA ? "rx-data" : frame.kind == ShKind::ACK ? "rx-ack" : "rx-notice", frame.from, receiver, frame.kind == ShKind::DATA ? frame.copy.packetId : 0);
        if (frame.kind == ShKind::ACK)
        {
            const auto pending = m_shPending.find(frame.ackFor);
            if (pending != m_shPending.end())
            {
                pending->second.Cancel();
                m_shPending.erase(pending);
            }
            return;
        }
        if (frame.kind == ShKind::NOTICE)
        {
            if (frame.linkOnly)
            {
                m_shBad[receiver].insert(frame.badLink);
            }
            else
            {
                m_shDown[receiver].insert(frame.downNode);
            }
            if (frame.upstream.size() > 1)
            {
                std::vector<uint32_t> rest(frame.upstream.begin() + 1, frame.upstream.end());
                const Time backoff = MilliSeconds(45 + (receiver * 37) % 160);
                Simulator::Schedule(backoff,
                                    &MeshExperiment::ShNotify,
                                    this,
                                    receiver,
                                    rest,
                                    frame.downNode,
                                    frame.linkOnly,
                                    frame.badLink);
            }
            return;
        }

        // DATA: acknowledge to the previous hop, then deliver or forward.
        ShFrame ack;
        ack.kind = ShKind::ACK;
        ack.from = receiver;
        ack.to = frame.from;
        ack.ackFor = tag.packetId;
        ShSend(receiver, ShNewFrame(ack), m_shAckBytes, 0, 0);

        const ShCopy& copy = frame.copy;
        std::vector<uint32_t> path = copy.path;
        path.push_back(receiver);
        const double now = Simulator::Now().GetSeconds();
        if (receiver == m_shTarget)
        {
            ShDelivery delivery{now, copy.packetId, path, copy.avoided};
            m_shDeliveries.push_back(delivery);
            const bool viaFailed = std::find(path.begin(), path.end(), m_shFailed) != path.end();
            if (m_shFailed != kNoIndex && !m_shRecovered && now >= m_shFailureAt && now <= m_shDeadline && !viaFailed &&
                (copy.avoided || m_shOriginAt[copy.packetId] >= m_shFailureAt))
            {
                m_shRecovered = true;
                m_shRecovery = delivery;
                Simulator::Stop();
            }
            return;
        }
        if (!m_placement[receiver].IsRelayCapable())
        {
            return; // terminals never relay
        }
        if (!m_shSeen[receiver].insert(copy.packetId).second)
        {
            return; // duplicate
        }
        const uint32_t remaining = m_options.ttl - static_cast<uint32_t>(path.size() - 1);
        if (remaining < 1)
        {
            return;
        }
        std::vector<uint32_t> rest(copy.rest.begin() + 1, copy.rest.end());
        const std::set<uint32_t>& knownDown = m_shDown[receiver];
        const std::set<uint64_t>& knownBad = m_shBad[receiver];
        if (rest.empty() || (rest.front() != m_shTarget && knownDown.count(rest.front())) ||
            knownBad.count(ShLinkKey(receiver, rest.front())))
        {
            std::set<uint32_t> excl = knownDown;
            excl.insert(path.begin(), path.end());
            excl.erase(m_shTarget);
            const std::vector<uint32_t> plan = ShPlanByLinkMargin(receiver, m_shTarget, excl, remaining, &knownBad, false, false);
            if (plan.size() < 2)
            {
                return;
            }
            rest.assign(plan.begin() + 1, plan.end());
        }
        if (rest.size() > remaining)
        {
            return;
        }
        ShCopy next;
        next.packetId = copy.packetId;
        next.path = path;
        next.rest = rest;
        next.avoided = copy.avoided;
        const Time backoff = MilliSeconds(45 + (receiver * 37 + copy.packetId * 17) % 160);
        Simulator::Schedule(m_shAckAirtime + backoff, &MeshExperiment::ShTransmit, this, next, uint32_t(0), uint32_t(0));
    }

    bool m_selfHeal{false};
    const ObstacleMap* m_shObstacles{nullptr};
    const std::vector<double>* m_shMean{nullptr};
    SfcRng* m_shRng{nullptr};
    uint32_t m_shTarget{0};
    std::vector<uint32_t> m_shV16Plan;
    uint32_t m_shAckBytes{16};
    Time m_shDataAirtime{Seconds(0)};
    Time m_shAckAirtime{Seconds(0)};
    Time m_shAckTimeout{Seconds(0)};
    double m_shStrongFloor{0.0};
    double m_shFailureAt{0.0};
    double m_shDeadline{0.0};
    uint32_t m_shFailed{std::numeric_limits<uint32_t>::max()};
    std::string m_shAbort;
    bool m_shRecovered{false};
    ShDelivery m_shBaseline;
    ShDelivery m_shRecovery;
    std::vector<ShDelivery> m_shDeliveries;
    std::unordered_map<uint32_t, double> m_shOriginAt;
    std::unordered_map<uint32_t, ShFrame> m_shFrames;
    std::unordered_map<uint32_t, EventId> m_shPending;
    std::map<uint32_t, std::set<uint32_t>> m_shDown;
    std::map<uint32_t, std::set<uint64_t>> m_shBad;
    std::map<uint32_t, std::set<uint32_t>> m_shSeen;
    uint32_t m_shNextFrameId{1};
    uint64_t m_shTransmissions{0};
    uint64_t m_shAckTimeouts{0};
    uint64_t m_shNotices{0};
    uint64_t m_shBelowSensitivity{0};

    static constexpr uint32_t kNoIndex = std::numeric_limits<uint32_t>::max();
    Options m_options;
    std::vector<PlacementNode> m_placement;
    std::unordered_map<std::string, uint32_t> m_indexByAddress;
    NodeContainer m_nodes;
    Ptr<BimObstacleLossModel> m_loss;
    Ptr<LoraChannel> m_channel;
    std::vector<Ptr<SimpleGatewayLoraPhy>> m_phys;
    std::vector<std::unique_ptr<MeshAgent>> m_agents;
    std::vector<bool> m_enabled;
    std::vector<std::deque<uint64_t>> m_seen;
    std::vector<std::unordered_map<uint64_t, EventId>> m_pendingForwards;
    LoraTxParameters m_txParams;
    const uint32_t m_frequencyHz{922100000};
    Time m_channelBusyUntil{Seconds(0)};
    uint32_t m_sourceIndex{kNoIndex};
    uint32_t m_sinkIndex{kNoIndex};
    uint32_t m_failureIndex{kNoIndex};
    double m_intervalSeconds{2.0};
    double m_startTimeSeconds{1.0};
    uint32_t m_sent{0};
    uint64_t m_phyTransmissions{0};
    uint64_t m_relayForwardsScheduled{0};
    uint64_t m_relayForwardsSuppressed{0};
    uint64_t m_cadBusyRetries{0};
    uint64_t m_duplicateDrops{0};
    uint64_t m_malformedDrops{0};
    uint64_t m_policyRejectedReceptions{0};
    double m_latencySumSeconds{0.0};
    double m_firstRecoveryAtSeconds{std::numeric_limits<double>::quiet_NaN()};
    std::unordered_map<uint32_t, Time> m_sentAt;
    std::set<uint32_t> m_deliveredPackets;
    std::map<uint8_t, uint32_t> m_hopHistogram;
    std::map<std::string, std::pair<uint32_t, double>> m_gatewayStats;
    std::map<uint32_t, std::string> m_deliveryGateway;
    std::map<uint32_t, double> m_deliveryRssi;
    std::unordered_map<uint32_t, std::unordered_map<uint32_t, HopTrace>> m_receptionTrace;
    std::map<uint32_t, PacketRoute> m_packetRoutes;
    std::vector<ReachabilityStats> m_reachability;
    std::vector<PlannedRoute> m_plannedRoutes;
    ObstacleMap m_obstacles;
};

void
MeshAgent::Receive(Ptr<const Packet> packet)
{
    m_experiment->OnReceive(m_index, packet);
}

// V17 self-heal campaign: round k (1..repeats) uses seed startSeed + k. The seed fixes the
// source terminal, the destination, the failure time and the failed node; the per-reception
// shadowing comes from the ns-3 generator with run = f(seed, draw).
int
RunSelfHealCampaign(const MeshExperiment::Options& options)
{
    const std::vector<PlacementNode> placement = LoadPlacement(options.placement);
    const ObstacleMap obstacles = LoadObstacleMap(options.obstacles);
    const std::size_t n = placement.size();
    std::vector<double> mean(n * n, 0.0);
    for (std::size_t a = 0; a < n; ++a)
    {
        for (std::size_t b = 0; b < n; ++b)
        {
            if (a == b) continue;
            const double distance = std::max(1.0, CalculateDistance(placement[a].position, placement[b].position));
            const auto found = obstacles.find(MakeObstacleKey(placement[a].address, placement[b].address));
            const double material = found == obstacles.end() ? 0.0 : found->second.materialLossDb;
            mean[a * n + b] = options.txPowerDbm - (31.7 + 10.0 * options.pathLossExponent * std::log10(distance) + material);
        }
    }
    std::vector<uint32_t> terminals;
    for (uint32_t i = 0; i < n; ++i)
    {
        if (!placement[i].IsRelayCapable()) terminals.push_back(i);
    }
    if (terminals.empty() || n < 3)
    {
        throw std::runtime_error("placement has no terminal");
    }

    const std::filesystem::path outputPath(options.output);
    if (outputPath.has_parent_path())
    {
        std::filesystem::create_directories(outputPath.parent_path());
    }
    std::ofstream out(outputPath);
    if (!out)
    {
        throw std::runtime_error("cannot write result: " + options.output);
    }
    auto pathJson = [&placement](const std::vector<uint32_t>& path) {
        std::ostringstream text;
        text << "[";
        for (std::size_t i = 0; i < path.size(); ++i)
        {
            text << (i ? ", " : "") << "\"" << JsonEscape(placement[path[i]].address) << "\"";
        }
        text << "]";
        return text.str();
    };

    std::ostringstream rows;
    rows << std::fixed << std::setprecision(6);
    double dataAirtime = 0.0, ackAirtime = 0.0, ackTimeout = 0.0, interval = 0.0;
    uint32_t successes = 0;
    double sum = 0.0, minS = std::numeric_limits<double>::infinity(), maxS = 0.0;
    for (uint32_t round = 1; round <= options.repeats; ++round)
    {
        const int64_t seed = options.startSeed + round;
        SfcRng rng(seed);
        std::map<std::string, uint32_t> rejected;
        bool done = false;
        for (uint32_t draw = 1; draw <= options.maxPairDraws && !done; ++draw)
        {
            const uint32_t source = terminals[rng.Int(static_cast<uint32_t>(terminals.size()))];
            uint32_t target = rng.Int(static_cast<uint32_t>(n - 1));
            if (target >= source) ++target;
            const uint64_t run = uint64_t(static_cast<uint32_t>(static_cast<uint64_t>(seed))) * 1000 + draw;
            SelfHealOutcome result;
            {
                MeshExperiment experiment(options);
                result = experiment.RunSelfHealPair(placement, &obstacles, &mean, run, source, target, rng);
                if (experiment.SelfHealDataAirtimeS() > 0.0)
                {
                    dataAirtime = experiment.SelfHealDataAirtimeS();
                    ackAirtime = experiment.SelfHealAckAirtimeS();
                    ackTimeout = experiment.SelfHealAckTimeoutS();
                    interval = experiment.SelfHealIntervalS();
                }
                Simulator::Destroy();
                experiment.ReleaseSelfHeal();
            }
            if (!result.ok)
            {
                ++rejected[result.reason];
                continue;
            }
            done = true;
            const bool onPath = result.prePath.size() >= 3 &&
                                std::find(result.prePath.begin() + 1, result.prePath.end() - 1, result.failed) != result.prePath.end() - 1;
            if (result.recovered)
            {
                ++successes;
                sum += result.recoveryS;
                minS = std::min(minS, result.recoveryS);
                maxS = std::max(maxS, result.recoveryS);
            }
            rows << (round > 1 ? ",\n" : "") << "    {\"round\": " << round << ", \"seed\": " << seed
                 << ", \"source\": \"" << JsonEscape(placement[source].address) << "\""
                 << ", \"target\": \"" << JsonEscape(placement[target].address) << "\""
                 << ", \"failed_node\": \"" << JsonEscape(placement[result.failed].address) << "\""
                 << ", \"failed_node_role\": \"" << JsonEscape(placement[result.failed].role) << "\""
                 << ", \"failed_on_pre_path\": " << (onPath ? "true" : "false")
                 << ", \"pre_path\": " << pathJson(result.prePath)
                 << ", \"post_path\": " << pathJson(result.postPath)
                 << ", \"success\": " << (result.recovered ? "true" : "false")
                 << ", \"recovery_s\": ";
            if (result.recovered) rows << result.recoveryS; else rows << "null";
            rows << ", \"failure_at_s\": " << result.failureAt << ", \"recovered_at_s\": ";
            if (result.recovered) rows << result.recoveredAt; else rows << "null";
            rows << ", \"recovery_packet\": \""
                 << (result.recovered ? (result.recoveryOriginAt >= result.failureAt ? "after-failure" : "in-flight") : "") << "\""
                 << ", \"pair_draws\": " << draw << ", \"rejected\": {";
            bool first = true;
            for (const auto& [reason, count] : rejected)
            {
                rows << (first ? "" : ", ") << "\"" << reason << "\": " << count;
                first = false;
            }
            rows << "}, \"transmissions\": " << result.transmissions << ", \"ack_timeouts\": " << result.ackTimeouts
                 << ", \"notices\": " << result.notices << ", \"phy_transmissions\": " << result.phyTransmissions
                 << ", \"cad_busy_retries\": " << result.cadBusyRetries
                 << ", \"below_sensitivity_drops\": " << result.belowSensitivity << "}";
            std::cout << "selfheal " << round << "/" << options.repeats << " seed=" << seed << " "
                      << placement[source].address << ">" << placement[target].address << " failed="
                      << placement[result.failed].address << " "
                      << (result.recovered ? std::to_string(result.recoveryS) : std::string("not-recovered")) << std::endl;
        }
        if (!done)
        {
            rows << (round > 1 ? ",\n" : "") << "    {\"round\": " << round << ", \"seed\": " << seed
                 << ", \"source\": \"\", \"target\": \"\", \"failed_node\": \"\", \"failed_node_role\": \"\""
                 << ", \"failed_on_pre_path\": false, \"pre_path\": [], \"post_path\": [], \"success\": false"
                 << ", \"recovery_s\": null, \"failure_at_s\": null, \"recovered_at_s\": null, \"recovery_packet\": \"\""
                 << ", \"pair_draws\": " << options.maxPairDraws << ", \"rejected\": {";
            bool first = true;
            for (const auto& [reason, count] : rejected)
            {
                rows << (first ? "" : ", ") << "\"" << reason << "\": " << count;
                first = false;
            }
            rows << "}, \"transmissions\": 0, \"ack_timeouts\": 0, \"notices\": 0, \"phy_transmissions\": 0"
                 << ", \"cad_busy_retries\": 0, \"below_sensitivity_drops\": 0, \"note\": \"no_testable_pair\"}";
        }
    }

    out << std::fixed << std::setprecision(6);
    out << "{\n  \"schema\": \"gopher-ns3-selfheal-v1\",\n  \"simulator\": \"ns-3.48 + signetlabdei/lorawan (SimpleGatewayLoraPhy, LoraChannel)\",\n";
    out << "  \"nodes\": " << n << ", \"terminals\": " << terminals.size() << ", \"edge_routers\": " << (n - terminals.size()) << ",\n";
    out << "  \"start_seed\": " << options.startSeed << ", \"repeats\": " << options.repeats << ", \"ns3_seed\": " << options.seed << ",\n";
    out << "  \"radio\": {\"frequency_mhz\": 922.1, \"sf\": " << unsigned(options.spreadingFactor)
        << ", \"bandwidth_khz\": 125, \"coding_rate\": \"4/6\", \"tx_power_dbm\": " << options.txPowerDbm
        << ", \"data_airtime_s\": " << dataAirtime << ", \"ack_airtime_s\": " << ackAirtime
        << ", \"ack_timeout_s\": " << ackTimeout << "},\n";
    out << "  \"propagation\": {\"path_loss_exponent\": " << options.pathLossExponent << ", \"shadow_sigma_db\": "
        << options.shadowSigmaDb << ", \"receiver_sensitivity_dbm\": " << options.receiverSensitivityDbm << "},\n";
    out << "  \"traffic\": {\"payload_bytes\": " << options.payloadBytes << ", \"interval_s\": " << interval
        << ", \"warmup_packets\": " << options.warmupPackets << ", \"ttl\": " << unsigned(options.ttl) << "},\n";
    out << "  \"recovery\": {\"recovery_limit_s\": " << options.recoveryLimitS << ", \"same_hop_retries\": "
        << options.sameHopRetries << ", \"max_failover_per_hop\": " << options.maxFailoverPerHop
        << ", \"failover_min_margin_sigma\": " << options.failoverMinMarginSigma << ", \"require_bypass_path\": "
        << (options.requireBypassPath ? "true" : "false") << "},\n";
    out << "  \"summary\": {\"runs\": " << options.repeats << ", \"successes\": " << successes << ", \"failures\": "
        << (options.repeats - successes) << ", \"mean_s\": ";
    if (successes) out << sum / successes; else out << "null";
    out << ", \"min_s\": ";
    if (successes) out << minS; else out << "null";
    out << ", \"max_s\": ";
    if (successes) out << maxS; else out << "null";
    out << "},\n  \"trials\": [\n" << rows.str() << "\n  ]\n}\n";
    return 0;
}

} // namespace

int
main(int argc, char* argv[])
{
    MeshExperiment::Options options;
    CommandLine cmd(__FILE__);
    cmd.AddValue("placement", "Absolute path to placement CSV", options.placement);
    cmd.AddValue("output", "Result JSON path", options.output);
    cmd.AddValue("mode", "coverage, mesh, reachability, routed_reachability, or planned_reachability (V16 destination-oriented Edge-Router path simulation)", options.mode);
    cmd.AddValue("source", "Source address; empty selects a stress terminal", options.source);
    cmd.AddValue("sink", "Mesh sink address", options.sink);
    cmd.AddValue("failedRouter", "Relay-capable router disabled during the run", options.failedRouter);
    cmd.AddValue("obstacles", "BIM ray-cast obstacle CSV", options.obstacles);
    cmd.AddValue("packets", "Number of source packets", options.packets);
    cmd.AddValue("payloadBytes", "Gopher application payload bytes", options.payloadBytes);
    cmd.AddValue("seed", "ns-3 RNG seed", options.seed);
    cmd.AddValue("run", "ns-3 RNG run number", options.run);
    cmd.AddValue("ttl", "Gopher controlled-flood TTL", options.ttl);
    cmd.AddValue("terminalRelays", "Allow terminal nodes to forward mesh packets", options.terminalRelays);
    cmd.AddValue("sf", "LoRa spreading factor", options.spreadingFactor);
    cmd.AddValue("txPowerDbm", "Transmit power in dBm", options.txPowerDbm);
    cmd.AddValue("interval", "Minimum source packet interval in seconds", options.intervalSeconds);
    cmd.AddValue("failureAt", "Failure injection time in seconds", options.failureAtSeconds);
    cmd.AddValue("pathLossExponent", "Indoor log-distance exponent", options.pathLossExponent);
    cmd.AddValue("wallLossDb", "Legacy V15 parameter; ignored by V16 thickness-based material loss", options.wallLossDb);
    cmd.AddValue("slabLossDb", "Legacy V15 parameter; ignored by V16 thickness-based material loss", options.slabLossDb);
    cmd.AddValue("shadowSigmaDb", "Per-reception log-normal shadowing sigma", options.shadowSigmaDb);
    cmd.AddValue("receiverSensitivityDbm", "Reference receiver sensitivity used for analytical availability output", options.receiverSensitivityDbm);
    cmd.AddValue("directMaxDistanceM", "V16 maximum distance for local direct delivery", options.directMaxDistanceM);
    cmd.AddValue("directMinMeanRssiDbm", "V16 minimum deterministic mean RSSI for local direct delivery", options.directMinMeanRssiDbm);
    cmd.AddValue("directMaxFloorGap", "V16 maximum floor-number gap for local direct delivery", options.directMaxFloorGap);
    cmd.AddValue("directMaxWalls", "V16 maximum concrete wall crossings for local direct delivery", options.directMaxWalls);
    cmd.AddValue("directMaxSlabs", "V16 maximum concrete slab crossings for local direct delivery", options.directMaxSlabs);
    cmd.AddValue("twoHopMaxSourceToDestEdgeM", "V16 maximum source-to-destination-edge distance for 2-hop terminal routing", options.twoHopMaxSourceToDestEdgeM);
    cmd.AddValue("twoHopMinSourceToDestEdgeRssiDbm", "V16 minimum mean RSSI from source to destination-near Edge Router for 2-hop routing", options.twoHopMinSourceToDestEdgeRssiDbm);
    cmd.AddValue("farDistanceM", "V16 endpoint distance that forces source-edge + destination-edge 3-hop routing", options.farDistanceM);
    cmd.AddValue("farFloorGap", "V16 floor gap that forces 3-hop routing", options.farFloorGap);
    cmd.AddValue("startSeed", "V17 self-heal: start seed N (round k uses N + k)", options.startSeed);
    cmd.AddValue("repeats", "V17 self-heal: number of rounds", options.repeats);
    cmd.AddValue("warmupPackets", "V17 self-heal: packets sent before the failure window", options.warmupPackets);
    cmd.AddValue("recoveryLimitS", "V17 self-heal: recovery time limit in seconds", options.recoveryLimitS);
    cmd.AddValue("sameHopRetries", "V17 self-heal: retransmissions to the same next hop", options.sameHopRetries);
    cmd.AddValue("maxFailoverPerHop", "V17 self-heal: failover attempts per hop", options.maxFailoverPerHop);
    cmd.AddValue("ackPayloadBytes", "V17 self-heal: ACK payload bytes (header is 16 bytes)", options.ackPayloadBytes);
    cmd.AddValue("ackGuardSymbols", "V17 self-heal: ACK timeout guard in LoRa symbols", options.ackGuardSymbols);
    cmd.AddValue("failoverMinMarginSigma", "V17 self-heal: link margin in shadowing sigmas", options.failoverMinMarginSigma);
    cmd.AddValue("maxPairDraws", "V17 self-heal: maximum pair draws per seed", options.maxPairDraws);
    cmd.AddValue("skipHopelessLinks", "V17 self-heal: never fail over onto a path whose weakest link has mean RSSI below the receiver sensitivity", options.skipHopelessLinks);
    cmd.AddValue("trace", "V17 self-heal: print every frame event", options.trace);
    cmd.AddValue("requireBypassPath", "V17 self-heal: test only pairs with a strong bypass path", options.requireBypassPath);
    cmd.Parse(argc, argv);

    if (options.placement.empty() || options.output.empty() || options.obstacles.empty())
    {
        std::cerr << "--placement, --obstacles and --output are required\n";
        return 2;
    }
    if (options.mode != "coverage" && options.mode != "mesh" && options.mode != "reachability" && options.mode != "routed_reachability" && options.mode != "planned_reachability" && options.mode != "selfheal")
    {
        std::cerr << "--mode must be coverage, mesh, reachability, routed_reachability, planned_reachability, or selfheal\n";
        return 2;
    }
    try
    {
        if (options.mode == "selfheal")
        {
            return RunSelfHealCampaign(options);
        }
        MeshExperiment experiment(options);
        experiment.Run();
    }
    catch (const std::exception& error)
    {
        std::cerr << "simulation failed: " << error.what() << '\n';
        Simulator::Destroy();
        return 1;
    }
    return 0;
}
